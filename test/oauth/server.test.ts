import { createHash, randomBytes } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { handleOAuth, isAllowedRedirect, redirectMatches, verifyBearer, type OAuthDeps } from '../../src/oauth/server.js';
import type { AuthCode, OAuthClient, OAuthStore, PendingAuth, StoredToken } from '../../src/oauth/store.js';

const ISSUER = 'https://mp.example.app';
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';

function memoryStore(): OAuthStore & { tokens: Map<string, StoredToken> } {
  const clients = new Map<string, OAuthClient>();
  const pending = new Map<string, PendingAuth>();
  const codes = new Map<string, AuthCode>();
  const tokens = new Map<string, StoredToken>();
  const now = () => new Date().toISOString();
  return {
    tokens,
    async countClients() { return clients.size; },
    async insertClient(c) { clients.set(c.clientId, c); },
    async getClient(id) { return clients.get(id) ?? null; },
    async insertPending(p) { pending.set(p.id, { ...p }); },
    async getPending(id) { return pending.get(id) ?? null; },
    async updatePending(id, patch) { Object.assign(pending.get(id)!, patch); },
    async takePending(id) { const p = pending.get(id) ?? null; pending.delete(id); return p; },
    async insertCode(c) { codes.set(c.codeHash, { ...c, usedAt: null }); },
    async useCode(h) { const c = codes.get(h); if (!c || c.usedAt) return null; c.usedAt = now(); return c; },
    async getCode(h) { return codes.get(h) ?? null; },
    async insertTokens(ts) { for (const t of ts) tokens.set(t.tokenHash, { ...t, revokedAt: null }); },
    async getToken(h) { return tokens.get(h) ?? null; },
    async revokeToken(h) { const t = tokens.get(h); if (!t || t.revokedAt) return false; t.revokedAt = now(); return true; },
    async revokeFamily(f) { for (const t of tokens.values()) if (t.familyId === f && !t.revokedAt) t.revokedAt = now(); },
    async revokeAll() { let n = 0; for (const t of tokens.values()) if (!t.revokedAt) { t.revokedAt = now(); n++; } return n; },
  };
}

let githubLogin = 'octocat';
const githubFetch: typeof fetch = async (input) => {
  const url = String(input);
  if (url.startsWith('https://github.com/login/oauth/access_token')) {
    return new Response(JSON.stringify({ access_token: 'gh-token' }), { status: 200 });
  }
  if (url === 'https://api.github.com/user') return new Response(JSON.stringify({ login: githubLogin }), { status: 200 });
  return new Response('not found', { status: 404 });
};

let store: ReturnType<typeof memoryStore>;
let deps: OAuthDeps;
let clock = Date.parse('2026-10-25T12:00:00Z');

beforeEach(() => {
  store = memoryStore();
  githubLogin = 'octocat';
  clock = Date.parse('2026-10-25T12:00:00Z');
  deps = {
    store,
    fetch: githubFetch,
    now: () => clock,
    config: { issuer: ISSUER, githubClientId: 'gh-client', githubClientSecret: 'gh-secret', allowedLogins: ['octocat', 'hubot'] },
  };
});

const call = (op: string, init: RequestInit & { url?: string } = {}) =>
  handleOAuth(new Request(init.url ?? `${ISSUER}/api/oauth?op=${op}`, init), op, deps);

const form = (o: Record<string, string>) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(o).toString(),
});

function pkce() {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

async function registerClient(redirect = CALLBACK): Promise<string> {
  const res = await call('register', { method: 'POST', body: JSON.stringify({ redirect_uris: [redirect], client_name: 'Claude' }) });
  expect(res.status).toBe(201);
  return ((await res.json()) as { client_id: string }).client_id;
}

/** Runs authorize → GitHub callback → consent and returns the redirect Location. */
async function signIn(clientId: string, challenge: string, decision = 'allow', redirect = CALLBACK) {
  const q = new URLSearchParams({
    response_type: 'code', client_id: clientId, redirect_uri: redirect, code_challenge: challenge,
    code_challenge_method: 'S256', state: 'client-state', resource: `${ISSUER}/api/mcp`,
  });
  const auth = await call('authorize', { url: `${ISSUER}/api/oauth?op=authorize&${q}` });
  expect(auth.status).toBe(302);
  const gh = new URL(auth.headers.get('Location')!);
  expect(gh.origin + gh.pathname).toBe('https://github.com/login/oauth/authorize');
  const state = gh.searchParams.get('state')!;
  const cb = await call('github-callback', { url: `${ISSUER}/api/oauth?op=github-callback&state=${state}&code=gh-code` });
  if (cb.status !== 200) return { callback: cb, location: null };
  const html = await cb.text();
  const consent = /name="consent" value="([^"]+)"/.exec(html)![1]!;
  const res = await call('consent', form({ state, consent, decision }));
  expect(res.status).toBe(302);
  return { callback: cb, location: new URL(res.headers.get('Location')!) };
}

async function exchange(clientId: string, code: string, verifier: string, redirect = CALLBACK) {
  return call('token', form({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: clientId, redirect_uri: redirect }));
}

describe('redirect rules', () => {
  it('allows Claude callbacks and loopback only', () => {
    expect(isAllowedRedirect(CALLBACK)).toBe(true);
    expect(isAllowedRedirect('http://localhost:33418/callback')).toBe(true);
    expect(isAllowedRedirect('https://evil.example/cb')).toBe(false);
    expect(isAllowedRedirect('http://claude.ai/api/mcp/auth_callback')).toBe(false);
    expect(isAllowedRedirect('https://claude.ai/api/mcp/auth_callback#x')).toBe(false);
  });
  it('lets loopback redirects vary the port but nothing else', () => {
    const reg = ['http://127.0.0.1:5000/callback'];
    expect(redirectMatches(reg, 'http://127.0.0.1:61234/callback')).toBe(true);
    expect(redirectMatches(reg, 'http://127.0.0.1:61234/other')).toBe(false);
    expect(redirectMatches([CALLBACK], 'https://claude.com/api/mcp/auth_callback')).toBe(false);
  });
});

describe('metadata', () => {
  it('advertises PKCE S256, public clients and the MCP resource', async () => {
    const as = (await (await call('as-metadata')).json()) as Record<string, unknown>;
    expect(as.issuer).toBe(ISSUER);
    expect(as.code_challenge_methods_supported).toEqual(['S256']);
    expect(as.token_endpoint_auth_methods_supported).toEqual(['none']);
    const pr = (await (await call('pr-metadata')).json()) as Record<string, unknown>;
    expect(pr.resource).toBe(`${ISSUER}/api/mcp`);
    expect(pr.authorization_servers).toEqual([ISSUER]);
  });
});

describe('registration', () => {
  it('rejects foreign redirect URIs and confidential clients', async () => {
    const bad = await call('register', { method: 'POST', body: JSON.stringify({ redirect_uris: ['https://evil.example/cb'] }) });
    expect(bad.status).toBe(400);
    const conf = await call('register', {
      method: 'POST',
      body: JSON.stringify({ redirect_uris: [CALLBACK], token_endpoint_auth_method: 'client_secret_basic' }),
    });
    expect(conf.status).toBe(400);
  });
});

describe('full sign-in flow', () => {
  it('issues tokens that verify, rotate, and die on refresh reuse', async () => {
    const clientId = await registerClient();
    const { verifier, challenge } = pkce();
    const { location } = await signIn(clientId, challenge);
    expect(location!.origin + location!.pathname).toBe(CALLBACK);
    expect(location!.searchParams.get('state')).toBe('client-state');
    expect(location!.searchParams.get('iss')).toBe(ISSUER);

    const res = await exchange(clientId, location!.searchParams.get('code')!, verifier);
    expect(res.status).toBe(200);
    const t1 = (await res.json()) as { access_token: string; refresh_token: string };
    const info = await verifyBearer(t1.access_token, deps);
    expect(info?.extra).toEqual({ login: 'octocat' });
    expect(info?.resource?.toString()).toBe(`${ISSUER}/api/mcp`);

    const r2 = await call('token', form({ grant_type: 'refresh_token', refresh_token: t1.refresh_token, client_id: clientId }));
    expect(r2.status).toBe(200);
    const t2 = (await r2.json()) as { access_token: string; refresh_token: string };
    expect(await verifyBearer(t2.access_token, deps)).toBeDefined();

    const reuse = await call('token', form({ grant_type: 'refresh_token', refresh_token: t1.refresh_token, client_id: clientId }));
    expect(reuse.status).toBe(400);
    expect(await verifyBearer(t2.access_token, deps)).toBeUndefined();
    const r3 = await call('token', form({ grant_type: 'refresh_token', refresh_token: t2.refresh_token, client_id: clientId }));
    expect(r3.status).toBe(400);
  });

  it('rejects a wrong PKCE verifier and revokes on code replay', async () => {
    const clientId = await registerClient();
    const { verifier, challenge } = pkce();
    const { location } = await signIn(clientId, challenge);
    const code = location!.searchParams.get('code')!;
    expect((await exchange(clientId, code, pkce().verifier)).status).toBe(400);

    // The code is spent by the failed attempt; a fresh flow then a replay revokes the family.
    const second = await signIn(clientId, challenge);
    const code2 = second.location!.searchParams.get('code')!;
    const ok = (await (await exchange(clientId, code2, verifier)).json()) as { access_token: string };
    expect(await verifyBearer(ok.access_token, deps)).toBeDefined();
    expect((await exchange(clientId, code2, verifier)).status).toBe(400);
    expect(await verifyBearer(ok.access_token, deps)).toBeUndefined();
  });

  it('refuses GitHub accounts outside the allowlist', async () => {
    githubLogin = 'stranger';
    const clientId = await registerClient();
    const { callback, location } = await signIn(clientId, pkce().challenge);
    expect(callback.status).toBe(403);
    expect(location).toBeNull();
  });

  it('returns access_denied when the user declines', async () => {
    const clientId = await registerClient();
    const { location } = await signIn(clientId, pkce().challenge, 'deny');
    expect(location!.searchParams.get('error')).toBe('access_denied');
    expect(location!.searchParams.get('code')).toBeNull();
  });

  it('rejects an expired code and a code for another client', async () => {
    const clientId = await registerClient();
    const other = await registerClient();
    const { verifier, challenge } = pkce();
    const a = await signIn(clientId, challenge);
    expect((await exchange(other, a.location!.searchParams.get('code')!, verifier)).status).toBe(400);
    const b = await signIn(clientId, challenge);
    clock += 301_000;
    expect((await exchange(clientId, b.location!.searchParams.get('code')!, verifier)).status).toBe(400);
  });

  it('stops verifying tokens once a login is removed from the allowlist', async () => {
    const clientId = await registerClient();
    const { verifier, challenge } = pkce();
    const { location } = await signIn(clientId, challenge);
    const t = (await (await exchange(clientId, location!.searchParams.get('code')!, verifier)).json()) as { access_token: string };
    deps.config.allowedLogins = ['hubot'];
    expect(await verifyBearer(t.access_token, deps)).toBeUndefined();
  });
});

describe('authorize validation', () => {
  it('shows an error page for unknown clients or unregistered redirects instead of redirecting', async () => {
    const clientId = await registerClient();
    const q = (o: Record<string, string>) => `${ISSUER}/api/oauth?op=authorize&${new URLSearchParams(o)}`;
    const unknown = await call('authorize', { url: q({ client_id: 'nope', redirect_uri: CALLBACK }) });
    expect(unknown.status).toBe(400);
    const foreign = await call('authorize', { url: q({ client_id: clientId, redirect_uri: 'https://evil.example/cb' }) });
    expect(foreign.status).toBe(400);
    expect(foreign.headers.get('Location')).toBeNull();
  });

  it('requires PKCE S256', async () => {
    const clientId = await registerClient();
    const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: CALLBACK, state: 's', code_challenge: 'x', code_challenge_method: 'plain' });
    const res = await call('authorize', { url: `${ISSUER}/api/oauth?op=authorize&${q}` });
    expect(new URL(res.headers.get('Location')!).searchParams.get('error')).toBe('invalid_request');
  });

  it('consent page carries a CSP that allows the client callback', async () => {
    const clientId = await registerClient();
    const { callback } = await signIn(clientId, pkce().challenge);
    expect(callback.headers.get('Content-Security-Policy')).toContain('form-action');
    expect(callback.headers.get('Content-Security-Policy')).toContain('https://claude.ai');
  });
});

describe('verifyBearer', () => {
  it('rejects unknown, missing and expired tokens', async () => {
    expect(await verifyBearer(undefined, deps)).toBeUndefined();
    expect(await verifyBearer('nope', deps)).toBeUndefined();
    const clientId = await registerClient();
    const { verifier, challenge } = pkce();
    const { location } = await signIn(clientId, challenge);
    const t = (await (await exchange(clientId, location!.searchParams.get('code')!, verifier)).json()) as { access_token: string };
    clock += 3601_000;
    expect(await verifyBearer(t.access_token, deps)).toBeUndefined();
  });
});
