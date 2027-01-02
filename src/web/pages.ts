import { joinCs } from '../core/week.js';
import { DARK, FONT, LIGHT, type Palette } from '../design/tokens.js';
import { escapeHtml } from '../email/template.js';
import type { ActionKind, CartLine, CartResult } from '../types.js';

export function securityHeaders(): Headers {
  return new Headers({
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Robots-Tag': 'noindex, nofollow',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy':
      "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  });
}

function cssVars(p: Palette): string {
  return (
    `--bg:${p.bg};--band:${p.band};--text:${p.text};--muted:${p.muted};` +
    `--action-bg:${p.actionBg};--action-text:${p.actionText};--control:${p.control};--line:${p.line}`
  );
}

const CSS = `
:root{color-scheme:light dark;--x:16px;${cssVars(LIGHT)}}
@media (prefers-color-scheme:dark){:root{${cssVars(DARK)}}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font-family:${FONT};font-size:16px;line-height:24px;-webkit-text-size-adjust:100%;overflow-wrap:break-word}
main{max-width:640px;margin:0 auto;padding:24px var(--x) 32px}
h1{font-size:28px;line-height:34px;font-weight:700;margin:0 0 16px}
h2{font-size:18px;line-height:24px;font-weight:600;margin:24px calc(-1*var(--x)) 8px;padding:12px var(--x);background:var(--band)}
p{margin:0 0 16px}
ol{margin:0 0 16px;padding-left:24px}
ol li{margin:0 0 8px}
form{margin:0}
.rows{list-style:none;margin:0;padding:0}
.rows li{padding:8px 0;border-bottom:1px solid var(--line)}
.rows li:last-child{border-bottom:0}
.detail{display:block;color:var(--muted)}
.muted{color:var(--muted)}
.pantry li{display:flex;align-items:center;justify-content:space-between;gap:16px;min-height:59px}
.pantry li>span{min-width:0}
.offers{margin-top:24px}
.added{font-weight:600}
.actions{display:flex;flex-direction:column;gap:12px;margin:24px 0 0}
.btn{display:block;width:100%;min-height:48px;padding:11px 16px;border:1px solid var(--action-bg);border-radius:8px;background:var(--action-bg);color:var(--action-text);font-family:inherit;font-size:16px;line-height:24px;font-weight:600;text-align:center;text-decoration:none;cursor:pointer}
.btn.secondary{background:transparent;color:var(--text);border-color:var(--control)}
.btn.small{width:auto;min-height:0;padding:8px 16px}
a:focus-visible,button:focus-visible,textarea:focus-visible{outline:3px solid var(--text);outline-offset:2px}
label{display:block;font-weight:600;margin:24px 0 8px}
textarea{display:block;width:100%;min-height:96px;padding:12px;border:1px solid var(--control);border-radius:8px;background:transparent;color:var(--text);font-family:inherit;font-size:16px;line-height:24px}
textarea::placeholder{color:var(--muted);opacity:1}
@media (min-width:600px){:root{--x:32px}main{padding-top:32px}.actions{flex-direction:row;flex-wrap:wrap}.actions .btn{width:auto;padding-left:32px;padding-right:32px}}
`;

export function page(opts: { title: string; bodyHtml: string; status?: number }): Response {
  const html =
    `<!doctype html><html lang="cs"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<meta name="color-scheme" content="light dark">` +
    `<meta name="robots" content="noindex, nofollow">` +
    `<title>${escapeHtml(opts.title)}</title><style>${CSS}</style></head>` +
    `<body><main><h1>${escapeHtml(opts.title)}</h1>${opts.bodyHtml}</main></body></html>`;
  return new Response(html, { status: opts.status ?? 200, headers: securityHeaders() });
}

function postButton(actionPath: string, label: string, secondary = false): string {
  return (
    `<form method="post" action="${escapeHtml(actionPath)}">` +
    `<button type="submit" class="btn${secondary ? ' secondary' : ''}">${escapeHtml(label)}</button></form>`
  );
}

function linkButton(href: string, label: string, secondary = false): string {
  return `<a class="btn${secondary ? ' secondary' : ''}" href="${escapeHtml(href)}">${escapeHtml(label)}</a>`;
}

export function confirmPage(opts: {
  kind: ActionKind;
  targetLabel: string;
  recipeTitles: string[];
  actionPath: string;
}): Response {
  if (opts.kind === 'cart') {
    const text = `Přidám do košíku Rohlík suroviny na ${opts.targetLabel}: ${joinCs(opts.recipeTitles)}.`;
    return page({
      title: 'Přidat suroviny do košíku?',
      bodyHtml: `<p>${escapeHtml(text)}</p>${actions(postButton(opts.actionPath, 'Přidat do košíku'))}`,
    });
  }
  const title = opts.recipeTitles[0] ?? '';
  const text = `Místo „${title}“ vyberu na ${opts.targetLabel} jiný recept a pošlu nový e-mail.`;
  return page({
    title: 'Vybrat jiný recept?',
    bodyHtml: `<p>${escapeHtml(text)}</p>${actions(postButton(opts.actionPath, 'Vybrat jiný recept'))}`,
  });
}

/** Buttons of a page: stacked on a phone, side by side from 600px. */
function actions(...items: string[]): string {
  return items.length === 0 ? '' : `<div class="actions">${items.join('')}</div>`;
}

/** The role is there because Safari drops list semantics from a list without bullets. */
function rows(items: string[]): string {
  return `<ul class="rows" role="list">${items.map((i) => `<li>${i}</li>`).join('')}</ul>`;
}

function section(heading: string, items: string[]): string {
  if (items.length === 0) return '';
  return `<h2>${escapeHtml(heading)} (${items.length})</h2>${rows(items)}`;
}

/** Shopping line for people: `gochujang | 1 ks` becomes `gochujang, 1 ks`. */
function rawLabel(raw: string): string {
  return raw
    .split('|')
    .map((part) => part.trim())
    .filter((part) => part !== '' && part !== 'spiz')
    .join(', ');
}

function addedLine(l: CartLine): string {
  const name = l.product?.productName ?? l.item.dotaz;
  const amount = l.product?.textualAmount;
  const parts = [amount ? `${l.quantity}× ${amount}` : `${l.quantity}×`];
  if (l.fromHistory) parts.push('už jsme kupovali');
  if (l.isBio) parts.push('BIO');
  return `${escapeHtml(name)}<span class="detail">${escapeHtml(parts.join(', '))}</span>`;
}

function failedLine(l: CartLine): string {
  const what = l.status === 'search_failed' ? 'Nepodařilo se vyhledat' : 'Nepodařilo se přidat';
  const note = l.note ? ` (${l.note})` : '';
  return `${escapeHtml(rawLabel(l.item.raw))}<span class="detail">${escapeHtml(`${what}${note}.`)}</span>`;
}

/** Pantry lookup for the "add one pantry item" buttons; null hides them. */
export interface PantryButtons {
  path: (dotaz: string) => string;
  added: string[];
}

/** One ingredient with its add button, or with the done label when `path` is null. */
function pantryRow(name: string, opts: { path: string | null; buttonLabel: string; doneLabel: string }): string {
  const right =
    opts.path === null
      ? `<span class="added">${escapeHtml(opts.doneLabel)}</span>`
      : `<form method="post" action="${escapeHtml(opts.path)}">` +
        `<button type="submit" class="btn small secondary" aria-label="${escapeHtml(opts.buttonLabel)}">Přidat</button></form>`;
  return `<li><span>${escapeHtml(name)}</span>${right}</li>`;
}

function pantrySection(heading: string, items: string[], buttons: PantryButtons | null): string {
  if (items.length === 0) return '';
  if (!buttons) return section(heading, items.map((d) => escapeHtml(d)));
  const added = new Set(buttons.added.map((d) => d.toLowerCase()));
  const lines = items.map((d) =>
    pantryRow(d, {
      path: added.has(d.toLowerCase()) ? null : buttons.path(d),
      buttonLabel: `Přidat ${d}`,
      doneLabel: 'Přidáno',
    }),
  );
  return (
    `<h2>${escapeHtml(heading)} (${items.length})</h2>` +
    `<p class="muted">Kdyby něco došlo, přidejte to do košíku po jednom.</p>` +
    `<ul class="rows pantry" role="list">${lines.join('')}</ul>`
  );
}

function cartActions(cartUrl: string, againPath: string | null): string {
  const again = againPath ? [postButton(againPath, 'Přidat znovu', true)] : [];
  return actions(linkButton(cartUrl, 'Otevřít košík'), ...again);
}

export function cartResultPage(
  result: CartResult,
  opts: { cartUrl: string; againPath: string | null; pantry?: PantryButtons | null },
): Response {
  const added = result.lines.filter((l) => l.status === 'added');
  const notFound = result.lines.filter((l) => l.status === 'not_found');
  const pantry = result.lines.filter((l) => l.status === 'skipped_pantry');
  const failed = result.lines.filter((l) => l.status === 'search_failed' || l.status === 'add_failed');

  let body = '';
  body += section('Přidáno', added.map(addedLine));
  body += section('Nenalezeno', notFound.map((l) => escapeHtml(rawLabel(l.item.raw))));
  body += pantrySection('Ze spíže', [...new Set(pantry.map((l) => l.item.dotaz))], opts.pantry ?? null);
  body += section('Chyba', failed.map(failedLine));
  body += cartActions(opts.cartUrl, opts.againPath);

  return page({
    title: result.added === 0 ? 'Něco se nepovedlo' : 'Hotovo, suroviny jsou v košíku',
    bodyHtml: body,
  });
}

export function alreadyUsedPage(opts: {
  kind: ActionKind;
  againPath: string | null;
  cartUrl: string;
  pantryItems?: string[];
  pantry?: PantryButtons | null;
}): Response {
  if (opts.kind === 'cart') {
    const text = 'Tyhle suroviny už jsou v košíku.';
    const body =
      cartActions(opts.cartUrl, opts.againPath) +
      pantrySection('Ze spíže', opts.pantryItems ?? [], opts.pantry ?? null);
    return page({ title: text, bodyHtml: body });
  }
  return page({
    title: 'Tenhle recept už byl vyměněn.',
    bodyHtml: `<p>Nový jídelníček najdete v e-mailu.</p>`,
  });
}

export function pantryResultPage(opts: {
  line: CartLine;
  pantryItems: string[];
  pantry: PantryButtons;
  cartUrl: string;
}): Response {
  const { line } = opts;
  let title: string;
  let body = '';
  if (line.status === 'added') {
    title = 'Přidáno do košíku';
    body += rows([addedLine(line)]);
  } else if (line.status === 'not_found') {
    title = `„${line.item.dotaz}“ jsem na Rohlíku nenašel`;
  } else {
    title = 'Přidání se nepovedlo';
    if (line.note) body += `<p class="muted">${escapeHtml(line.note)}</p>`;
  }
  body += actions(linkButton(opts.cartUrl, 'Otevřít košík'));
  body += pantrySection('Ze spíže', opts.pantryItems, opts.pantry);
  return page({ title, bodyHtml: body });
}

/** Bought ingredients offered for the pantry list; each form adds one, the button on top adds all that still wait. */
export function pantryOfferPage(opts: {
  items: { name: string; inPantry: boolean }[];
  /** Where a button posts; null = all that still wait. */
  path: (name: string | null) => string;
}): Response {
  const waiting = opts.items.filter((i) => !i.inPantry);
  const lines = opts.items.map((i) =>
    pantryRow(i.name, {
      path: i.inPantry ? null : opts.path(i.name),
      buttonLabel: `Přidat ${i.name} do spíže`,
      doneLabel: 'Ve spíži',
    }),
  );
  let body = `<p class="muted">Co přidáte do spíže, se znovu nekoupí.</p>`;
  if (waiting.length >= 2) body += actions(postButton(opts.path(null), 'Přidat vše do spíže'));
  body += `<ul class="rows pantry offers" role="list">${lines.join('')}</ul>`;
  return page({ title: 'Co přidat do spíže?', bodyHtml: body });
}

export function rerollResultPage(opts: {
  dayLabel: string;
  oldTitle: string;
  newTitle: string;
  recipeUrl: string;
}): Response {
  const text = `Na ${opts.dayLabel} je nově „${opts.newTitle}“ (místo „${opts.oldTitle}“). Poslal jsem aktualizovaný e-mail.`;
  return page({
    title: 'Hotovo',
    bodyHtml: `<p>${escapeHtml(text)}</p>${actions(linkButton(opts.recipeUrl, 'Zobrazit recept', true))}`,
  });
}

export function errorPage(status: number, message: string): Response {
  return page({ title: message, bodyHtml: '', status });
}

/** Reconnect Rohlík from any device: sign in in a new tab, then paste the unreachable callback address back. */
export function rohlikConnectPage(opts: { startPath: string; formPath: string; token: string; error?: string }): Response {
  const err = opts.error ? `<p role="alert"><strong>${escapeHtml(opts.error)}</strong></p>` : '';
  return page({
    title: 'Připojit Rohlík',
    status: opts.error ? 400 : 200,
    bodyHtml:
      err +
      `<ol>` +
      `<li>Klepněte na tlačítko a přihlaste se k Rohlíku. Otevře se v nové kartě.</li>` +
      `<li>Po přihlášení prohlížeč ukáže chybu, že stránku <em>localhost</em> nejde otevřít. To je v pořádku.</li>` +
      `<li>Zkopírujte celou adresu z adresního řádku té karty, vraťte se sem a vložte ji níže. Máte na to pár minut.</li>` +
      `</ol>` +
      actions(
        `<a class="btn" href="${escapeHtml(opts.startPath)}" target="_blank" rel="noopener noreferrer">Přihlásit se k Rohlíku</a>`,
      ) +
      `<form method="post" action="${escapeHtml(opts.formPath)}">` +
      `<input type="hidden" name="t" value="${escapeHtml(opts.token)}">` +
      `<label for="url">Adresa z adresního řádku</label>` +
      `<textarea id="url" name="url" required autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="http://localhost:53682/callback?code=…"></textarea>` +
      actions(`<button type="submit" class="btn secondary">Dokončit připojení</button>`) +
      `</form>`,
  });
}

export function rohlikConnectedPage(opts: { email: string | null }): Response {
  const who = opts.email ? ` jako ${escapeHtml(opts.email)}` : '';
  return page({
    title: 'Rohlík je připojený',
    bodyHtml: `<p>Přihlášení${who} je uložené. Okno můžete zavřít.</p>`,
  });
}
