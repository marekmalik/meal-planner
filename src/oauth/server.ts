// OAuth 2.1 authorization server for the MCP endpoint (public clients, PKCE S256 only).
// Identity comes from GitHub; only logins on the allowlist can finish a sign-in, and the
// user confirms on a consent page before a code is issued.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { AuthInfo } from '@modelcontextprotocol/server';
import { escapeHtml } from '../email/template.js';
import { errorPage, page } from '../web/pages.js';
import type { OAuthClient, OAuthStore } from './store.js';

export interface OAuthConfig {
  /** Public origin of the app, no trailing slash. Also the issuer. */
  issuer: string;
  githubClientId: string;
  githubClientSecret: string;
  /** Lowercase GitHub logins allowed to sign in. */
  allowedLogins: string[];
}

export interface OAuthDeps {
  store: OAuthStore;
  config: OAuthConfig;
  fetch: typeof fetch;
  now: () => number;
}

export const SCOPE = 'mcp';
export const ACCESS_TTL_S = 3600;
export const REFRESH_TTL_S = 30 * 24 * 3600;
const CODE_TTL_S = 300;
const PENDING_TTL_S = 600;
const MAX_CLIENTS = 500;
const CLAUDE_CALLBACKS = ['https://claude.ai/api/mcp/auth_callback', 'https://claude.com/api/mcp/auth_callback'];
const CIMD_HOSTS = ['claude.ai', 'claude.com'];
const B64URL_43_128 = /^[A-Za-z0-9\-._~]{43,128}$/;

export const resourceUrl = (c: OAuthConfig) => `${c.issuer}/api/mcp`;

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const randomToken = () => randomBytes(32).toString('base64url');
const isoIn = (deps: OAuthDeps, seconds: number) => new Date(deps.now() + seconds * 1000).toISOString();
const expired = (deps: OAuthDeps, iso: string) => Date.parse(iso) <= deps.now();

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

function isLoopback(u: URL): boolean {
  return u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1');
}

/** Redirect URIs a client may register: Claude's callbacks or a loopback address (RFC 8252). */
export function isAllowedRedirect(uri: string): boolean {
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  if (u.username || u.password || u.hash) return false;
  return CLAUDE_CALLBACKS.includes(uri) || isLoopback(u);
}

/** Exact match, except that loopback redirects may use any port (RFC 8252 §7.3). */
export function redirectMatches(registered: string[], uri: string): boolean {
  if (registered.includes(uri)) return true;
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  if (!isLoopback(u) || u.username || u.hash) return false;
  return registered.some((r) => {
    try {
      const ru = new URL(r);
      return isLoopback(ru) && ru.hostname === u.hostname && ru.pathname === u.pathname && ru.search === u.search;
    } catch {
      return false;
    }
  });
}

function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      Pragma: 'no-cache',
      'Access-Control-Allow-Origin': '*',
      ...extra,
    },
  });
}

const oauthError = (error: string, description: string, status = 400) =>
  json({ error, error_description: description }, status);

function redirect(location: string): Response {
  return new Response(null, { status: 302, headers: { Location: location, 'Cache-Control': 'no-store' } });
}

function redirectWithParams(base: string, params: Record<string, string | null | undefined>): Response {
  const u = new URL(base);
  for (const [k, v] of Object.entries(params)) if (v != null) u.searchParams.set(k, v);
  return redirect(u.toString());
}

/** Resolves a client: a registered one, or a Client ID Metadata Document hosted by Claude. */
async function resolveClient(deps: OAuthDeps, clientId: string): Promise<OAuthClient | null> {
  if (!clientId) return null;
  if (!clientId.startsWith('https://')) return deps.store.getClient(clientId);
  let u: URL;
  try {
    u = new URL(clientId);
  } catch {
    return null;
  }
  if (!CIMD_HOSTS.includes(u.hostname) || u.port) return null;
  try {
    const res = await deps.fetch(u, { redirect: 'error', signal: AbortSignal.timeout(5000), headers: { Accept: 'application/json' } });
    if (!res.ok) return null;
    const text = await res.text();
    if (text.length > 65536) return null;
    const doc = JSON.parse(text) as { client_id?: unknown; client_name?: unknown; redirect_uris?: unknown };
    if (doc.client_id !== clientId || !Array.isArray(doc.redirect_uris)) return null;
    const uris = doc.redirect_uris.filter((x): x is string => typeof x === 'string' && isAllowedRedirect(x));
    if (uris.length === 0) return null;
    return { clientId, clientName: typeof doc.client_name === 'string' ? doc.client_name.slice(0, 100) : u.hostname, redirectUris: uris };
  } catch {
    return null;
  }
}

function asMetadata(c: OAuthConfig) {
  return {
    issuer: c.issuer,
    authorization_endpoint: `${c.issuer}/oauth/authorize`,
    token_endpoint: `${c.issuer}/oauth/token`,
    registration_endpoint: `${c.issuer}/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: [SCOPE],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  };
}

function prMetadata(c: OAuthConfig) {
  return {
    resource: resourceUrl(c),
    authorization_servers: [c.issuer],
    scopes_supported: [SCOPE],
    bearer_methods_supported: ['header'],
    resource_name: 'Meal planner',
  };
}

async function register(req: Request, deps: OAuthDeps): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return oauthError('invalid_client_metadata', 'body must be JSON');
  }
  const uris = body.redirect_uris;
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > 5 || !uris.every((u) => typeof u === 'string' && isAllowedRedirect(u))) {
    return oauthError('invalid_redirect_uri', 'redirect_uris must be Claude callbacks or loopback addresses');
  }
  const method = body.token_endpoint_auth_method;
  if (method !== undefined && method !== 'none') {
    return oauthError('invalid_client_metadata', 'only public clients (token_endpoint_auth_method "none") are supported');
  }
  const grants = body.grant_types;
  if (grants !== undefined && (!Array.isArray(grants) || !grants.every((g) => g === 'authorization_code' || g === 'refresh_token'))) {
    return oauthError('invalid_client_metadata', 'unsupported grant_types');
  }
  if ((await deps.store.countClients()) >= MAX_CLIENTS) {
    return oauthError('invalid_client_metadata', 'client registration limit reached');
  }
  const client: OAuthClient = {
    clientId: `mc_${randomBytes(16).toString('base64url')}`,
    clientName: typeof body.client_name === 'string' ? body.client_name.slice(0, 100) : '',
    redirectUris: uris as string[],
  };
  await deps.store.insertClient(client);
  return json(
    {
      client_id: client.clientId,
      client_id_issued_at: Math.floor(deps.now() / 1000),
      client_name: client.clientName,
      redirect_uris: client.redirectUris,
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    },
    201,
  );
}

async function authorize(req: Request, deps: OAuthDeps): Promise<Response> {
  const q = new URL(req.url).searchParams;
  const clientId = q.get('client_id') ?? '';
  const redirectUri = q.get('redirect_uri') ?? '';
  const client = await resolveClient(deps, clientId);
  if (!client) return errorPage(400, 'Neznámá aplikace. Přidejte konektor v Claude znovu.');
  if (!redirectUri || !redirectMatches(client.redirectUris, redirectUri)) {
    return errorPage(400, 'Neplatná adresa pro návrat. Přidejte konektor v Claude znovu.');
  }
  // From here on, errors go back to the client's redirect URI.
  const state = q.get('state');
  const back = (error: string, description: string) =>
    redirectWithParams(redirectUri, { error, error_description: description, state, iss: deps.config.issuer });
  if (q.get('response_type') !== 'code') return back('unsupported_response_type', 'only code is supported');
  const challenge = q.get('code_challenge') ?? '';
  if (q.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) {
    return back('invalid_request', 'PKCE with S256 is required');
  }
  const resource = q.get('resource');
  if (resource !== null && resource.replace(/\/$/, '') !== resourceUrl(deps.config)) {
    return back('invalid_target', 'unknown resource');
  }

  const internalState = randomToken();
  await deps.store.insertPending({
    id: sha256(internalState),
    clientId: client.clientId,
    clientName: client.clientName,
    redirectUri,
    codeChallenge: challenge,
    clientState: state,
    scope: SCOPE,
    login: null,
    consentHash: null,
    expiresAt: isoIn(deps, PENDING_TTL_S),
  });
  return redirectWithParams('https://github.com/login/oauth/authorize', {
    client_id: deps.config.githubClientId,
    redirect_uri: `${deps.config.issuer}/oauth/github/callback`,
    scope: 'read:user',
    state: internalState,
    allow_signup: 'false',
  });
}

async function githubLogin(deps: OAuthDeps, code: string): Promise<string | null> {
  const tokenRes = await deps.fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: deps.config.githubClientId,
      client_secret: deps.config.githubClientSecret,
      code,
      redirect_uri: `${deps.config.issuer}/oauth/github/callback`,
    }),
    signal: AbortSignal.timeout(10000),
  });
  if (!tokenRes.ok) return null;
  const tokenBody = (await tokenRes.json()) as { access_token?: string };
  if (!tokenBody.access_token) return null;
  const userRes = await deps.fetch('https://api.github.com/user', {
    headers: {
      Authorization: `Bearer ${tokenBody.access_token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'meal-planner',
    },
    signal: AbortSignal.timeout(10000),
  });
  if (!userRes.ok) return null;
  const user = (await userRes.json()) as { login?: string };
  return typeof user.login === 'string' ? user.login.toLowerCase() : null;
}

function withConsentCsp(res: Response): Response {
  const headers = new Headers(res.headers);
  // Chrome applies form-action to the redirect that follows the POST, so the client callbacks must be allowed.
  headers.set(
    'Content-Security-Policy',
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://claude.ai https://claude.com http://localhost:* http://127.0.0.1:*; base-uri 'none'; frame-ancestors 'none'",
  );
  return new Response(res.body, { status: res.status, headers });
}

async function githubCallback(req: Request, deps: OAuthDeps): Promise<Response> {
  const q = new URL(req.url).searchParams;
  const state = q.get('state') ?? '';
  const code = q.get('code') ?? '';
  const pending = state ? await deps.store.getPending(sha256(state)) : null;
  if (!pending || expired(deps, pending.expiresAt) || pending.login) {
    return errorPage(400, 'Přihlášení vypršelo. Zkuste to v Claude znovu.');
  }
  if (!code) {
    await deps.store.takePending(pending.id);
    return redirectWithParams(pending.redirectUri, { error: 'access_denied', state: pending.clientState, iss: deps.config.issuer });
  }
  const login = await githubLogin(deps, code);
  if (!login) {
    await deps.store.takePending(pending.id);
    return errorPage(502, 'Nepodařilo se ověřit účet na GitHubu. Zkuste to znovu.');
  }
  if (!deps.config.allowedLogins.includes(login)) {
    await deps.store.takePending(pending.id);
    return errorPage(403, `Účet ${login} nemá k jídelníčku přístup.`);
  }
  const consent = randomToken();
  await deps.store.updatePending(pending.id, { login, consentHash: sha256(consent) });
  const host = new URL(pending.redirectUri).host;
  const appName = pending.clientName ? `${escapeHtml(pending.clientName)} (${escapeHtml(host)})` : escapeHtml(host);
  return withConsentCsp(
    page({
      title: 'Povolit přístup k jídelníčku?',
      bodyHtml:
        `<p>Aplikace <strong>${appName}</strong> chce ovládat jídelníček za účet <strong>${escapeHtml(login)}</strong>: ` +
        `číst recepty a historii, měnit rozvrh, vyměňovat jídla, přidávat do košíku Rohlík a navrhovat nové recepty.</p>` +
        `<form method="post" action="/oauth/consent">` +
        `<input type="hidden" name="state" value="${escapeHtml(state)}">` +
        `<input type="hidden" name="consent" value="${escapeHtml(consent)}">` +
        `<div class="actions">` +
        `<button type="submit" class="btn" name="decision" value="allow">Povolit</button>` +
        `<button type="submit" class="btn secondary" name="decision" value="deny">Zamítnout</button>` +
        `</div></form>`,
    }),
  );
}

async function consentSubmit(req: Request, deps: OAuthDeps): Promise<Response> {
  const form = new URLSearchParams(await req.text());
  const state = form.get('state') ?? '';
  const consent = form.get('consent') ?? '';
  const pending = state ? await deps.store.takePending(sha256(state)) : null;
  if (!pending || expired(deps, pending.expiresAt) || !pending.login || !pending.consentHash) {
    return errorPage(400, 'Přihlášení vypršelo. Zkuste to v Claude znovu.');
  }
  if (!safeEqual(pending.consentHash, sha256(consent))) return errorPage(400, 'Neplatný formulář. Zkuste to znovu.');
  if (form.get('decision') !== 'allow') {
    return redirectWithParams(pending.redirectUri, { error: 'access_denied', state: pending.clientState, iss: deps.config.issuer });
  }
  const code = randomToken();
  await deps.store.insertCode({
    codeHash: sha256(code),
    clientId: pending.clientId,
    redirectUri: pending.redirectUri,
    codeChallenge: pending.codeChallenge,
    login: pending.login,
    scope: pending.scope,
    familyId: randomUUID(),
    expiresAt: isoIn(deps, CODE_TTL_S),
  });
  return redirectWithParams(pending.redirectUri, { code, state: pending.clientState, iss: deps.config.issuer });
}

async function issueTokens(deps: OAuthDeps, t: { clientId: string; login: string; scope: string; familyId: string }): Promise<Response> {
  const access = randomToken();
  const refresh = randomToken();
  await deps.store.insertTokens([
    { tokenHash: sha256(access), kind: 'access', ...t, expiresAt: isoIn(deps, ACCESS_TTL_S) },
    { tokenHash: sha256(refresh), kind: 'refresh', ...t, expiresAt: isoIn(deps, REFRESH_TTL_S) },
  ]);
  return json({ access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL_S, refresh_token: refresh, scope: t.scope });
}

async function token(req: Request, deps: OAuthDeps): Promise<Response> {
  const form = new URLSearchParams(await req.text());
  const clientId = form.get('client_id') ?? '';
  const grant = form.get('grant_type');
  const allowed = (login: string) => deps.config.allowedLogins.includes(login);

  if (grant === 'authorization_code') {
    const code = form.get('code') ?? '';
    const verifier = form.get('code_verifier') ?? '';
    const hash = sha256(code);
    const c = await deps.store.useCode(hash);
    if (!c) {
      // A replayed code revokes everything issued from it (OAuth 2.1 §4.1.3).
      const replay = code ? await deps.store.getCode(hash) : null;
      if (replay) await deps.store.revokeFamily(replay.familyId);
      return oauthError('invalid_grant', 'invalid or used code');
    }
    if (expired(deps, c.expiresAt)) return oauthError('invalid_grant', 'code expired');
    if (c.clientId !== clientId) return oauthError('invalid_grant', 'client mismatch');
    if (c.redirectUri !== (form.get('redirect_uri') ?? '')) return oauthError('invalid_grant', 'redirect_uri mismatch');
    if (!B64URL_43_128.test(verifier)) return oauthError('invalid_grant', 'invalid code_verifier');
    const computed = createHash('sha256').update(verifier).digest('base64url');
    if (!safeEqual(computed, c.codeChallenge)) return oauthError('invalid_grant', 'PKCE verification failed');
    if (!allowed(c.login)) return oauthError('invalid_grant', 'account no longer allowed');
    return issueTokens(deps, { clientId: c.clientId, login: c.login, scope: c.scope, familyId: c.familyId });
  }

  if (grant === 'refresh_token') {
    const hash = sha256(form.get('refresh_token') ?? '');
    const t = await deps.store.getToken(hash);
    if (!t || t.kind !== 'refresh') return oauthError('invalid_grant', 'invalid refresh token');
    if (t.revokedAt) {
      // Reuse of a rotated refresh token: assume theft, kill the whole family.
      await deps.store.revokeFamily(t.familyId);
      return oauthError('invalid_grant', 'refresh token reused');
    }
    if (expired(deps, t.expiresAt) || t.clientId !== clientId) return oauthError('invalid_grant', 'invalid refresh token');
    if (!allowed(t.login)) {
      await deps.store.revokeFamily(t.familyId);
      return oauthError('invalid_grant', 'account no longer allowed');
    }
    if (!(await deps.store.revokeToken(hash))) {
      await deps.store.revokeFamily(t.familyId);
      return oauthError('invalid_grant', 'refresh token reused');
    }
    return issueTokens(deps, { clientId: t.clientId, login: t.login, scope: t.scope, familyId: t.familyId });
  }

  return oauthError('unsupported_grant_type', 'use authorization_code or refresh_token');
}

export type OAuthOp = 'as-metadata' | 'pr-metadata' | 'register' | 'authorize' | 'github-callback' | 'consent' | 'token';

export async function handleOAuth(req: Request, op: string, deps: OAuthDeps): Promise<Response> {
  const method = req.method.toUpperCase();
  if (method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, MCP-Protocol-Version',
      },
    });
  }
  const routes: Record<OAuthOp, { method: 'GET' | 'POST'; fn: (r: Request, d: OAuthDeps) => Promise<Response> }> = {
    'as-metadata': { method: 'GET', fn: async (_r, d) => json(asMetadata(d.config)) },
    'pr-metadata': { method: 'GET', fn: async (_r, d) => json(prMetadata(d.config)) },
    register: { method: 'POST', fn: register },
    authorize: { method: 'GET', fn: authorize },
    'github-callback': { method: 'GET', fn: githubCallback },
    consent: { method: 'POST', fn: consentSubmit },
    token: { method: 'POST', fn: token },
  };
  const route = routes[op as OAuthOp];
  if (!route) return json({ error: 'not_found' }, 404);
  if (route.method !== method) return json({ error: 'method_not_allowed' }, 405);
  return route.fn(req, deps);
}

export async function verifyBearer(bearer: string | undefined, deps: OAuthDeps): Promise<AuthInfo | undefined> {
  if (!bearer) return undefined;
  const t = await deps.store.getToken(sha256(bearer));
  if (!t || t.kind !== 'access' || t.revokedAt || expired(deps, t.expiresAt)) return undefined;
  if (!deps.config.allowedLogins.includes(t.login)) return undefined;
  return {
    token: bearer,
    clientId: t.clientId,
    scopes: t.scope.split(' '),
    expiresAt: Math.floor(Date.parse(t.expiresAt) / 1000),
    resource: new URL(resourceUrl(deps.config)),
    extra: { login: t.login },
  };
}

export function loadOAuthConfig(env: NodeJS.ProcessEnv = process.env): OAuthConfig {
  const need = (k: string) => {
    const v = env[k];
    if (!v) throw new Error(`Missing env ${k}`);
    return v;
  };
  return {
    issuer: need('APP_URL').replace(/\/$/, ''),
    githubClientId: need('GITHUB_OAUTH_CLIENT_ID'),
    githubClientSecret: need('GITHUB_OAUTH_CLIENT_SECRET'),
    allowedLogins: need('ALLOWED_GITHUB_LOGINS')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  };
}
