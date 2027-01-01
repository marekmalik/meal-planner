import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import type { Repo } from '../types.js';
import { ROHLIK_MCP_URL } from './mcpClient.js';

export const AUTH_ISSUER = 'https://identity.rohlik.cz';
export const AUTHORIZE_URL = `${AUTH_ISSUER}/oauth2/authorize`;
export const TOKEN_URL = `${AUTH_ISSUER}/oauth2/token`;
export const REGISTER_URL = `${AUTH_ISSUER}/connect/register`;
export const REDIRECT_URI = 'http://localhost:53682/callback';
export const SCOPE = 'openid email roles offline_access';
export const SECRET_NAME = 'rohlik_oauth';

const PORT = 53682;
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;

/** Who the Rohlík token belongs to, from the id_token of the code exchange. */
export interface RohlikIdentity {
  sub: string;
  email: string | null;
}

export interface RohlikAuth {
  clientId: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: string /* ISO */;
  obtainedAt: string;
  /** Missing on tokens stored before identities were recorded. */
  identity?: RohlikIdentity;
}

/** The refresh token is dead (Rohlík sessions last about 30 days); only a new login helps. */
export class RohlikReauthRequired extends Error {
  constructor(status: number) {
    super(
      `Rohlík token refresh failed (${status}): invalid_grant — the Rohlík login expired (sessions last about 30 days). ` +
        'Reconnect with the link in the alert email, the reconnect_rohlik MCP tool, or: npm run mp -- rohlik login',
    );
    this.name = 'RohlikReauthRequired';
  }
}

type SecretRepo = Pick<Repo, 'getSecret' | 'putSecret'>;

const b64url = (b: Buffer) => b.toString('base64url');

async function readJson(res: Response): Promise<Record<string, any>> {
  try {
    const body = await res.json();
    return body && typeof body === 'object' ? (body as Record<string, any>) : {};
  } catch {
    return {};
  }
}

function errorField(body: Record<string, any>): string {
  return typeof body.error === 'string' ? body.error : 'unknown_error';
}

function authFromTokenResponse(clientId: string, t: Record<string, any>, previousRefresh?: string): RohlikAuth {
  const now = Date.now();
  const expiresIn = typeof t.expires_in === 'number' ? t.expires_in : Number(t.expires_in) || 0;
  return {
    clientId,
    accessToken: t.access_token,
    refreshToken: t.refresh_token ?? previousRefresh,
    expiresAt: new Date(now + expiresIn * 1000).toISOString(),
    obtainedAt: new Date(now).toISOString(),
  };
}

/** Reads sub and email from an id_token received directly from the token endpoint over TLS (OIDC Core 3.1.3.7). */
export function identityFromIdToken(idToken: unknown): RohlikIdentity | null {
  if (typeof idToken !== 'string') return null;
  const part = idToken.split('.')[1];
  if (!part) return null;
  try {
    const claims = JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, unknown>;
    if (typeof claims.sub !== 'string' || claims.sub === '') return null;
    return { sub: claims.sub, email: typeof claims.email === 'string' ? claims.email : null };
  } catch {
    return null;
  }
}

/** Registers a public client. Rohlík only allows loopback redirect URIs for dynamic registration. */
export async function register(fetchFn: typeof fetch = fetch): Promise<string> {
  const res = await fetchFn(REGISTER_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client_name: 'meal-planner (private)',
      redirect_uris: [REDIRECT_URI],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope: SCOPE,
    }),
  });
  const body = await readJson(res);
  if (!res.ok || typeof body.client_id !== 'string') {
    throw new Error(`Rohlík client registration failed (${res.status}): ${errorField(body)}`);
  }
  return body.client_id;
}

export interface LoginRequest {
  clientId: string;
  verifier: string;
  state: string;
  authorizeUrl: string;
}

/** Registers a client and builds a PKCE authorization request. */
export async function newLoginRequest(fetchFn: typeof fetch = fetch): Promise<LoginRequest> {
  const clientId = await register(fetchFn);
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash('sha256').update(verifier).digest());
  const state = b64url(randomBytes(16));
  const url = new URL(AUTHORIZE_URL);
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    scope: SCOPE,
    resource: ROHLIK_MCP_URL,
  }).toString();
  return { clientId, verifier, state, authorizeUrl: url.toString() };
}

/** Exchanges an authorization code for tokens and records whose account they belong to. */
export async function exchangeCode(
  args: { clientId: string; code: string; verifier: string },
  fetchFn: typeof fetch = fetch,
): Promise<RohlikAuth> {
  const res = await fetchFn(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: args.code,
      redirect_uri: REDIRECT_URI,
      client_id: args.clientId,
      code_verifier: args.verifier,
      resource: ROHLIK_MCP_URL,
    }),
  });
  const t = await readJson(res);
  if (!res.ok || typeof t.access_token !== 'string' || typeof t.refresh_token !== 'string') {
    throw new Error(`Rohlík code exchange failed (${res.status}): ${errorField(t)}`);
  }
  const identity = identityFromIdToken(t.id_token);
  return { ...authFromTokenResponse(args.clientId, t), ...(identity ? { identity } : {}) };
}

export async function interactiveLogin(opts?: { openUrl?: (url: string) => void }): Promise<RohlikAuth> {
  const openUrl = opts?.openUrl ?? ((url: string) => execFile('open', [url]));
  const { clientId, verifier, state, authorizeUrl } = await newLoginRequest();

  const code = await new Promise<string>((resolve, reject) => {
    const srv = createServer((req, res) => {
      const u = new URL(req.url ?? '/', REDIRECT_URI);
      if (u.pathname !== '/callback') {
        res.end();
        return;
      }
      res.end('Done, you can close this window.');
      clearTimeout(timer);
      srv.close();
      const error = u.searchParams.get('error');
      const code = u.searchParams.get('code');
      if (u.searchParams.get('state') !== state) reject(new Error('Rohlík login failed: state mismatch'));
      else if (error) reject(new Error(`Rohlík login failed: ${error}: ${u.searchParams.get('error_description') ?? ''}`));
      else if (!code) reject(new Error('Rohlík login failed: no authorization code'));
      else resolve(code);
    });
    const timer = setTimeout(() => {
      srv.close();
      reject(new Error('Rohlík login timed out after 5 minutes'));
    }, LOGIN_TIMEOUT_MS);
    srv.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    srv.listen(PORT, () => openUrl(authorizeUrl));
  });

  return exchangeCode({ clientId, code, verifier });
}

export async function refreshAuth(a: RohlikAuth, fetchFn: typeof fetch = fetch): Promise<RohlikAuth> {
  const res = await fetchFn(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: a.refreshToken,
      client_id: a.clientId,
      resource: ROHLIK_MCP_URL,
    }),
  });
  const t = await readJson(res);
  if (!res.ok || typeof t.access_token !== 'string') {
    if (errorField(t) === 'invalid_grant') throw new RohlikReauthRequired(res.status);
    throw new Error(`Rohlík token refresh failed (${res.status}): ${errorField(t)}`);
  }
  const next = authFromTokenResponse(a.clientId, t, a.refreshToken);
  return a.identity ? { ...next, identity: a.identity } : next;
}

async function readAuth(repo: SecretRepo): Promise<{ auth: RohlikAuth; version: number } | null> {
  const s = await repo.getSecret(SECRET_NAME);
  if (!s) return null;
  return { auth: JSON.parse(s.value) as RohlikAuth, version: s.version };
}

export async function getAccessToken(
  repo: SecretRepo,
  opts?: { minValidityMs?: number; fetchFn?: typeof fetch; now?: () => number },
): Promise<string> {
  const minValidityMs = opts?.minValidityMs ?? 10 * 60 * 1000;
  const now = opts?.now ?? Date.now;
  const isValid = (a: RohlikAuth) => Date.parse(a.expiresAt) - now() > minValidityMs;

  const stored = await readAuth(repo);
  if (!stored) throw new Error('Rohlík is not connected. Run: mp rohlik login');
  if (isValid(stored.auth)) return stored.auth.accessToken;

  const next = await refreshAuth(stored.auth, opts?.fetchFn);
  if (await repo.putSecret(SECRET_NAME, JSON.stringify(next), stored.version)) return next.accessToken;

  // Someone else refreshed concurrently; our refresh token may already be rotated away.
  const again = await readAuth(repo);
  if (again && isValid(again.auth)) return again.auth.accessToken;
  throw new Error('Rohlík token race; retry');
}

export async function ensureFresh(
  repo: SecretRepo,
  opts?: { maxAgeMs?: number; fetchFn?: typeof fetch; now?: () => number },
): Promise<'refreshed' | 'fresh' | 'not_connected'> {
  const maxAgeMs = opts?.maxAgeMs ?? 24 * 60 * 60 * 1000;
  const now = opts?.now ?? Date.now;
  const isFresh = (a: RohlikAuth) => now() - Date.parse(a.obtainedAt) <= maxAgeMs;

  const stored = await readAuth(repo);
  if (!stored) return 'not_connected';
  if (isFresh(stored.auth)) return 'fresh';

  const next = await refreshAuth(stored.auth, opts?.fetchFn);
  if (await repo.putSecret(SECRET_NAME, JSON.stringify(next), stored.version)) return 'refreshed';

  const again = await readAuth(repo);
  if (again && isFresh(again.auth)) return 'fresh';
  throw new Error('Rohlík token race; retry');
}
