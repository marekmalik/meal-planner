import { finishWebLogin, startWebLogin, WebLoginError } from '../rohlik/webLogin.js';
import { audited } from './audit.js';
import { OpError, type Actor, type Deps } from './types.js';

export interface RohlikLoginStart {
  authorizeUrl: string;
  expiresAt: string;
}

/** Starts a Rohlík login that can be finished from any device by pasting the callback address. */
export async function startRohlikLogin(deps: Deps, { actor }: { actor: Actor }): Promise<RohlikLoginStart> {
  const box: { started?: RohlikLoginStart } = {};
  // The audit log gets only the expiry, not the sign-in URL.
  await audited(deps, actor, 'reconnect_rohlik', {}, async () => {
    box.started = await startWebLogin(deps.repo, { now: () => deps.now().getTime() });
    return { expiresAt: box.started.expiresAt };
  });
  if (!box.started) throw new Error('Rohlík login did not start');
  return box.started;
}

/** Finishes the login from the pasted http://localhost:53682/callback?… address. */
export async function finishRohlikLogin(
  deps: Deps,
  { pastedUrl, actor, requireKnownIdentity = false }: { pastedUrl: string; actor: Actor; requireKnownIdentity?: boolean },
): Promise<{ expiresAt: string; email: string | null }> {
  // The pasted address carries the authorization code: never audit it.
  return audited(deps, actor, 'finish_rohlik_login', {}, async () => {
    try {
      return await finishWebLogin(deps.repo, pastedUrl, { now: () => deps.now().getTime(), requireKnownIdentity });
    } catch (err) {
      if (err instanceof WebLoginError) {
        const code = err.code === 'race' ? 'conflict' : err.code === 'exchange_failed' ? 'upstream' : 'invalid';
        throw Object.assign(new OpError(code, err.message), { cause: err });
      }
      throw err;
    }
  });
}
