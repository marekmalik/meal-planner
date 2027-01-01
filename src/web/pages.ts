import { joinCs } from '../core/week.js';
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

const CSS = `
*{box-sizing:border-box}
body{margin:0;padding:16px;background:#f6f6f6;color:#1a1a1a;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.5}
main{max-width:560px;margin:0 auto;background:#fff;border-radius:12px;padding:24px}
h1{font-size:22px;line-height:1.3;margin:0 0 16px}
h2{font-size:16px;margin:20px 0 8px}
p{margin:0 0 12px}
ul{margin:0 0 12px;padding-left:20px}
li{margin:0 0 4px}
form{margin:0}
.btn{display:block;width:100%;text-align:center;border-radius:50px;padding:14px 20px;font-size:16px;font-weight:600;text-decoration:none;border:1px solid #1a1a1a;background:#1a1a1a;color:#fff;cursor:pointer;margin:8px 0;font-family:inherit}
.btn.secondary{background:#fff;color:#1a1a1a;border-color:#e0e0e0}
.tag{display:inline-block;border-radius:50px;padding:1px 8px;font-size:11px;font-weight:700;text-transform:uppercase;margin-left:6px;background:#e6f4ea;color:#1e6e3d}
.muted{color:#777;font-size:14px}
ul.pantry{list-style:none;padding:0}
ul.pantry li{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 0;border-bottom:1px solid #f0f0f0;margin:0}
.btn.small{display:inline-block;width:auto;padding:6px 16px;font-size:14px;margin:0}
ol{margin:0 0 12px;padding-left:20px}
ol li{margin:0 0 8px}
label{display:block;font-weight:600;margin:16px 0 4px}
textarea{width:100%;min-height:96px;border:1px solid #e0e0e0;border-radius:8px;padding:10px;font:14px ui-monospace,Menlo,monospace}
`;

export function page(opts: { title: string; bodyHtml: string; status?: number }): Response {
  const html =
    `<!doctype html><html lang="cs"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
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
      bodyHtml: `<p>${escapeHtml(text)}</p>${postButton(opts.actionPath, 'Přidat do košíku')}`,
    });
  }
  const title = opts.recipeTitles[0] ?? '';
  const text = `Místo „${title}“ vyberu na ${opts.targetLabel} jiný recept a pošlu nový e-mail.`;
  return page({
    title: 'Vybrat jiný recept?',
    bodyHtml: `<p>${escapeHtml(text)}</p>${postButton(opts.actionPath, 'Vybrat jiný recept')}`,
  });
}

function addedLine(l: CartLine): string {
  const name = l.product?.productName ?? l.item.dotaz;
  const amount = l.product?.textualAmount ? ` ${l.product.textualAmount}` : '';
  let html = escapeHtml(`${name} – ${l.quantity}×${amount}`);
  if (l.fromHistory) html += `<span class="tag">⭐ už jsme kupovali</span>`;
  if (l.isBio) html += `<span class="tag">BIO</span>`;
  return html;
}

function section(heading: string, items: string[]): string {
  if (items.length === 0) return '';
  return `<h2>${escapeHtml(heading)} (${items.length})</h2><ul>${items.map((i) => `<li>${i}</li>`).join('')}</ul>`;
}

/** Pantry lookup for the "add one pantry item" buttons; null hides them. */
export interface PantryButtons {
  path: (dotaz: string) => string;
  added: string[];
}

function pantrySection(heading: string, items: string[], buttons: PantryButtons | null): string {
  if (items.length === 0) return '';
  if (!buttons) return section(heading, items.map((d) => escapeHtml(d)));
  const added = new Set(buttons.added.map((d) => d.toLowerCase()));
  const rows = items.map((d) => {
    const right = added.has(d.toLowerCase())
      ? `<span class="tag">✓ přidáno</span>`
      : `<form method="post" action="${escapeHtml(buttons.path(d))}"><button type="submit" class="btn small secondary">Přidat</button></form>`;
    return `<li><span>${escapeHtml(d)}</span>${right}</li>`;
  });
  return (
    `<h2>${escapeHtml(heading)} (${items.length})</h2>` +
    `<p class="muted">Kdyby něco došlo, přidejte to do košíku po jednom.</p>` +
    `<ul class="pantry">${rows.join('')}</ul>`
  );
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
  body += section('Nenalezeno', notFound.map((l) => escapeHtml(l.item.raw)));
  body += pantrySection('Ze spíže', [...new Set(pantry.map((l) => l.item.dotaz))], opts.pantry ?? null);
  body += section(
    'Chyba',
    failed.map((l) => escapeHtml(l.note ? `${l.item.raw} – ${l.note}` : l.item.raw)),
  );
  body += linkButton(opts.cartUrl, 'Otevřít košík');
  if (opts.againPath) body += postButton(opts.againPath, 'Přidat znovu', true);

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
    let body = linkButton(opts.cartUrl, 'Otevřít košík');
    if (opts.againPath) body += postButton(opts.againPath, 'Přidat znovu', true);
    body += pantrySection('Ze spíže', opts.pantryItems ?? [], opts.pantry ?? null);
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
    body += `<ul><li>${addedLine(line)}</li></ul>`;
  } else if (line.status === 'not_found') {
    title = `„${line.item.dotaz}“ jsem na Rohlíku nenašel`;
  } else {
    title = 'Přidání se nepovedlo';
    if (line.note) body += `<p class="muted">${escapeHtml(line.note)}</p>`;
  }
  body += linkButton(opts.cartUrl, 'Otevřít košík');
  body += pantrySection('Ze spíže', opts.pantryItems, opts.pantry);
  return page({ title, bodyHtml: body });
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
    bodyHtml: `<p>${escapeHtml(text)}</p>${linkButton(opts.recipeUrl, 'Zobrazit recept', true)}`,
  });
}

export function errorPage(status: number, message: string): Response {
  return page({ title: message, bodyHtml: '', status });
}

/** Reconnect Rohlík from any device: sign in in a new tab, then paste the unreachable callback address back. */
export function rohlikConnectPage(opts: { startPath: string; formPath: string; token: string; error?: string }): Response {
  const err = opts.error ? `<p><strong>${escapeHtml(opts.error)}</strong></p>` : '';
  return page({
    title: 'Připojit Rohlík',
    status: opts.error ? 400 : 200,
    bodyHtml:
      err +
      `<ol>` +
      `<li>Klepni na tlačítko a přihlas se k Rohlíku. Otevře se v nové kartě.</li>` +
      `<li>Po přihlášení prohlížeč ukáže chybu, že stránku <em>localhost</em> nejde otevřít. To je v pořádku.</li>` +
      `<li>Zkopíruj celou adresu z adresního řádku té karty, vrať se sem a vlož ji níže. Máš na to pár minut.</li>` +
      `</ol>` +
      `<a class="btn" href="${escapeHtml(opts.startPath)}" target="_blank" rel="noopener noreferrer">Přihlásit se k Rohlíku</a>` +
      `<form method="post" action="${escapeHtml(opts.formPath)}">` +
      `<input type="hidden" name="t" value="${escapeHtml(opts.token)}">` +
      `<label for="url">Adresa z adresního řádku</label>` +
      `<textarea id="url" name="url" required autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="http://localhost:53682/callback?code=…"></textarea>` +
      `<button type="submit" class="btn">Dokončit připojení</button></form>`,
  });
}

export function rohlikConnectedPage(opts: { email: string | null }): Response {
  const who = opts.email ? ` jako ${escapeHtml(opts.email)}` : '';
  return page({
    title: 'Rohlík je připojený',
    bodyHtml: `<p>Přihlášení${who} je uložené. Okno můžeš zavřít.</p>`,
  });
}
