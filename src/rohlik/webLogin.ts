// Rohlík login from any device. Rohlík only allows loopback redirect URIs for dynamically
// registered clients, so after signing in the browser lands on an unreachable
// http://localhost:53682/callback?code=…&state=… page. The user pastes that address back
// (into the web page or an MCP tool) and the server finishes the PKCE exchange it started.
import { timingSafeEqual } from 'node:crypto';
import type { Repo } from '../types.js';
import { REDIRECT_URI, SECRET_NAME, exchangeCode, newLoginRequest, type RohlikAuth } from './auth.js';

export const PENDING_SECRET = 'rohlik_oauth_pending';
export const PENDING_TTL_MS = 15 * 60 * 1000;

type SecretRepo = Pick<Repo, 'getSecret' | 'putSecret'>;

interface Pending {
  clientId: string;
  verifier: string;
  state: string;
  expiresAt: string;
  used: boolean;
}

export type WebLoginErrorCode =
  | 'invalid_url'
  | 'rohlik_denied'
  | 'no_pending'
  | 'expired'
  | 'state_mismatch'
  | 'exchange_failed'
  | 'identity_mismatch'
  | 'first_login'
  | 'race';

export class WebLoginError extends Error {
  constructor(
    readonly code: WebLoginErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'WebLoginError';
  }
}

interface Opts {
  fetchFn?: typeof fetch;
  now?: () => number;
}

interface FinishOpts extends Opts {
  /** Only replace a token whose Rohlík account is already known (the email-link path). */
  requireKnownIdentity?: boolean;
}

/** Starts a login; a newer start replaces any unfinished one. Returns the Rohlík sign-in URL. */
export async function startWebLogin(repo: SecretRepo, opts?: Opts): Promise<{ authorizeUrl: string; expiresAt: string }> {
  const now = opts?.now ?? Date.now;
  const req = await newLoginRequest(opts?.fetchFn);
  const expiresAt = new Date(now() + PENDING_TTL_MS).toISOString();
  const pending: Pending = { clientId: req.clientId, verifier: req.verifier, state: req.state, expiresAt, used: false };
  for (let attempt = 0; attempt < 2; attempt++) {
    const cur = await repo.getSecret(PENDING_SECRET);
    if (await repo.putSecret(PENDING_SECRET, JSON.stringify(pending), cur?.version ?? null)) {
      return { authorizeUrl: req.authorizeUrl, expiresAt };
    }
  }
  throw new WebLoginError('race', 'Another Rohlík login started at the same time; try again.');
}

function parsePasted(pasted: string): URL {
  const raw = pasted.trim();
  if (raw === '' || raw.length > 4096) throw new WebLoginError('invalid_url', 'The pasted address is empty or too long.');
  let u: URL;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`);
  } catch {
    throw new WebLoginError('invalid_url', 'The pasted text is not an address.');
  }
  const expected = new URL(REDIRECT_URI);
  if (u.host !== expected.host || u.pathname !== expected.pathname) {
    throw new WebLoginError('invalid_url', `Paste the address that starts with ${REDIRECT_URI}.`);
  }
  return u;
}

function sameString(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** Finishes the login from the pasted callback address and stores the new token. */
export async function finishWebLogin(
  repo: SecretRepo,
  pasted: string,
  opts?: FinishOpts,
): Promise<{ expiresAt: string; email: string | null }> {
  const now = opts?.now ?? Date.now;
  const u = parsePasted(pasted);
  const error = u.searchParams.get('error');
  if (error) throw new WebLoginError('rohlik_denied', `Rohlík refused the sign-in: ${error}`);
  const code = u.searchParams.get('code') ?? '';
  const state = u.searchParams.get('state') ?? '';
  if (code === '' || state === '') throw new WebLoginError('invalid_url', 'The pasted address has no code or state.');

  const row = await repo.getSecret(PENDING_SECRET);
  const pending = row ? (JSON.parse(row.value) as Pending) : null;
  if (!row || !pending || pending.used) throw new WebLoginError('no_pending', 'No Rohlík login is waiting; start a new one.');
  if (Date.parse(pending.expiresAt) <= now()) throw new WebLoginError('expired', 'The Rohlík login expired; start a new one.');
  if (!sameString(state, pending.state)) {
    throw new WebLoginError('state_mismatch', 'The address belongs to a different login; use the latest sign-in link.');
  }
  // Single use: whoever flips `used` first owns this login.
  if (!(await repo.putSecret(PENDING_SECRET, JSON.stringify({ ...pending, verifier: '', used: true }), row.version))) {
    throw new WebLoginError('no_pending', 'This Rohlík login was already finished; start a new one.');
  }

  let next: RohlikAuth;
  try {
    next = await exchangeCode({ clientId: pending.clientId, code, verifier: pending.verifier }, opts?.fetchFn);
  } catch (err) {
    throw new WebLoginError('exchange_failed', err instanceof Error ? err.message : String(err));
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    const cur = await repo.getSecret(SECRET_NAME);
    const prev = cur ? (JSON.parse(cur.value) as RohlikAuth) : null;
    if (opts?.requireKnownIdentity && !prev?.identity) {
      throw new WebLoginError(
        'first_login',
        'The connected Rohlík account is not known yet; connect it the first time via the reconnect_rohlik MCP tool or the CLI.',
      );
    }
    if (prev?.identity && next.identity?.sub !== prev.identity.sub) {
      throw new WebLoginError(
        'identity_mismatch',
        `Signed in to a different Rohlík account (${next.identity?.email ?? 'unknown'}) than the connected one (${prev.identity.email ?? prev.identity.sub}); nothing was changed.`,
      );
    }
    if (await repo.putSecret(SECRET_NAME, JSON.stringify(next), cur?.version ?? null)) {
      return { expiresAt: next.expiresAt, email: next.identity?.email ?? null };
    }
  }
  throw new WebLoginError('race', 'Storing the Rohlík token collided with another write; try again.');
}
