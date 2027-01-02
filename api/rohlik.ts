// Reconnect Rohlík from any device; vercel.json rewrites /rohlik/<op> to /api/rohlik?op=<op>.
//   GET  /rohlik/connect?t=…  page: sign-in button + form to paste the callback address
//   GET  /rohlik/start?t=…    starts a login and redirects to Rohlík
//   POST /rohlik/connect      finishes the login from the pasted address
// The signed `t` (src/links/connectToken.ts) comes from the alert email.
import { createDeps } from '../src/deps.js';
import { verifyConnectToken } from '../src/links/connectToken.js';
import { alert } from '../src/ops/alerts.js';
import { finishRohlikLogin, startRohlikLogin } from '../src/ops/rohlikLogin.js';
import type { Actor, Deps } from '../src/ops/types.js';
import { WebLoginError, type WebLoginErrorCode } from '../src/rohlik/webLogin.js';
import { errorPage, rohlikConnectedPage, rohlikConnectPage, securityHeaders } from '../src/web/pages.js';

const ACTOR: Actor = { kind: 'link', id: 'rohlik-connect' };
const MAX_FORM_BYTES = 16 * 1024;

const MESSAGES: Record<WebLoginErrorCode, string> = {
  invalid_url: 'Tohle není adresa, na kterou vás Rohlík poslal. Vložte celou adresu začínající http://localhost:53682/callback.',
  rohlik_denied: 'Rohlík přihlášení odmítl. Zkuste to znovu.',
  no_pending: 'Žádné přihlášení nečeká na dokončení. Klepněte znovu na „Přihlásit se k Rohlíku“.',
  expired: 'Přihlášení vypršelo. Klepněte znovu na „Přihlásit se k Rohlíku“.',
  state_mismatch: 'Adresa patří k jinému pokusu o přihlášení. Použijte tu z posledního přihlášení.',
  exchange_failed: 'Rohlík kód nepřijal (možná vypršel). Klepněte znovu na „Přihlásit se k Rohlíku“.',
  identity_mismatch: 'Přihlásili jste se k jinému účtu Rohlíku, než který je připojený. Nic se nezměnilo.',
  first_login: 'První připojení udělejte přes Claude (napište „připoj Rohlík“) nebo z notebooku. Odkaz z e-mailu jen obnovuje už připojený účet.',
  race: 'Něco se zrovna měnilo souběžně. Zkuste to prosím znovu.',
};

function webLoginCode(err: unknown): WebLoginErrorCode | null {
  const cause = err instanceof Error ? (err as Error & { cause?: unknown }).cause : undefined;
  if (cause instanceof WebLoginError) return cause.code;
  return err instanceof WebLoginError ? err.code : null;
}

async function readForm(req: Request): Promise<URLSearchParams | null> {
  const text = await req.text();
  if (text.length > MAX_FORM_BYTES) return null;
  return new URLSearchParams(text);
}

async function handle(req: Request): Promise<Response> {
  let deps: Deps;
  try {
    deps = createDeps();
  } catch (err) {
    console.error('rohlik: misconfigured:', err instanceof Error ? err.message : err);
    return errorPage(500, 'Něco se pokazilo. Zkuste to prosím za chvíli znovu.');
  }
  const url = new URL(req.url);
  const op = url.searchParams.get('op') ?? '';
  const valid = (t: string | null | undefined) =>
    typeof t === 'string' && verifyConnectToken(t, deps.config.linkSigningKey, deps.now().getTime());
  const pagePaths = (t: string) => ({
    startPath: `/rohlik/start?t=${encodeURIComponent(t)}`,
    formPath: '/rohlik/connect',
    token: t,
  });
  const expiredLink = () => errorPage(403, 'Odkaz je neplatný nebo už vypršel. Nový přijde v dalším upozornění, nebo napište Claudovi „připoj Rohlík“.');

  if (op === 'connect' && req.method === 'GET') {
    const t = url.searchParams.get('t');
    if (!valid(t)) return expiredLink();
    return rohlikConnectPage(pagePaths(t!));
  }

  if (op === 'start' && req.method === 'GET') {
    const t = url.searchParams.get('t');
    if (!valid(t)) return expiredLink();
    try {
      const { authorizeUrl } = await startRohlikLogin(deps, { actor: ACTOR });
      const headers = securityHeaders();
      headers.set('Location', authorizeUrl);
      return new Response(null, { status: 302, headers });
    } catch (err) {
      console.error('rohlik: start failed:', err instanceof Error ? err.message : err);
      return errorPage(502, 'Rohlík teď neodpovídá. Zkuste to prosím za chvíli znovu.');
    }
  }

  if (op === 'connect' && req.method === 'POST') {
    const form = await readForm(req);
    const t = form?.get('t');
    if (!form || !valid(t)) return expiredLink();
    try {
      const { email } = await finishRohlikLogin(deps, {
        pastedUrl: form.get('url') ?? '',
        actor: ACTOR,
        requireKnownIdentity: true,
      });
      return rohlikConnectedPage({ email });
    } catch (err) {
      const code = webLoginCode(err);
      if (code === 'identity_mismatch') {
        await alert(deps, 'Rohlík – jiný účet', err instanceof Error ? err.message : String(err), undefined, { force: true });
      }
      if (code) return rohlikConnectPage({ ...pagePaths(t!), error: MESSAGES[code] });
      console.error('rohlik: finish failed:', err instanceof Error ? err.message : err);
      return errorPage(500, 'Něco se pokazilo. Zkuste to prosím za chvíli znovu.');
    }
  }

  return errorPage(404, 'Tahle stránka neexistuje.');
}

export const GET = handle;
export const POST = handle;
