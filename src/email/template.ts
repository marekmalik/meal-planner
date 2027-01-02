import { DARK, FONT, LIGHT, type Palette } from '../design/tokens.js';
import type { Day, Recipe } from '../types.js';

export interface EmailDay {
  day: Day;
  dayLabel: string;
  dateLabel: string;
  /** Category shown next to the date; absent or null for a main dish that is the only meal of its day. */
  mealLabel?: string | null;
  recipe: Recipe;
  recipeUrl: string;
  /** '' when the recipe has no shopping list: no cart button. */
  cartUrl: string;
  rerollUrl: string;
  changed: boolean;
}

export interface WeeklyEmailInput {
  weekLabel: string;
  days: EmailDay[];
  /** '' when no recipe has a shopping list. */
  cartAllUrl: string;
  novinkyToConfirm: { title: string; recipeUrl: string }[];
  /** Bought ingredients offered for the pantry list and the page that adds them; absent = nothing to offer. */
  pantryOffer?: { names: string[]; url: string };
  isUpdate: boolean;
  /** The email plans only a part of the week. */
  partial?: boolean;
  /** Date the buttons expire, e.g. "10. ledna"; set when the email goes out the week before. */
  expiresLabel?: string;
}

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const NBSP = '\u00a0';

/** Keeps the day number and the month on one line. */
function nbsp(s: string): string {
  return s.replace(/(\d\.) /g, '$1\u00a0');
}

function plural(n: number, one: string, few: string, many: string): string {
  if (n === 1) return one;
  return n >= 2 && n <= 4 ? few : many;
}

function shortDay(dayLabel: string): string {
  return dayLabel.slice(0, 2).toLowerCase();
}

function metaParts(recipe: Recipe): string[] {
  const parts: string[] = [];
  if (recipe.porce != null) parts.push(`Porcí: ${recipe.porce}`);
  if (recipe.casMin != null) parts.push(`${recipe.casMin} min`);
  return parts;
}

const LAYOUT_TABLE = 'role="presentation" cellpadding="0" cellspacing="0" border="0"';

function pantryItems(recipe: Recipe): string[] {
  return recipe.nakup.filter((n) => n.spiz).map((n) => n.dotaz);
}

const BUTTON_CLASS = { primary: 'b1', secondary: 'b2', band: 'b3' };

function button(href: string, label: string, kind: 'primary' | 'secondary' | 'band'): string {
  const primary = kind === 'primary';
  const bg = primary ? LIGHT.actionBg : kind === 'band' ? LIGHT.band : LIGHT.bg;
  const border = primary ? LIGHT.actionBg : LIGHT.control;
  const color = primary ? LIGHT.actionText : LIGHT.text;
  // The side padding stays small so that two buttons fit a phone whose client ignores the style elements.
  return (
    `<td class="b ${BUTTON_CLASS[kind]}" align="center" bgcolor="${bg}" style="background:${bg};border:1px solid ${border};border-radius:8px;mso-padding-alt:12px 32px;">` +
    `<a href="${escapeHtml(href)}" class="${primary ? 'b1t' : 't'}" style="display:block;padding:11px 15px;color:${color};font-size:16px;line-height:24px;font-weight:600;text-decoration:none;">` +
    `${escapeHtml(label)}</a></td>`
  );
}

function buttonRow(buttons: string[], marginTop: number): string {
  const gap = '<td class="sp" width="12" style="width:12px;font-size:0;line-height:0;">&nbsp;</td>';
  return `<table class="bt" ${LAYOUT_TABLE} style="margin-top:${marginTop}px;"><tr>${buttons.join(gap)}</tr></table>`;
}

function dateLine(d: EmailDay): string {
  return `${d.dateLabel}${d.mealLabel ? ` · ${d.mealLabel}` : ''}${d.changed ? ' · vyměněno' : ''}`;
}

function showIngredients(d: EmailDay): boolean {
  return d.recipe.ingredients.length > 0 || !d.mealLabel;
}

function cartAllLabel(input: WeeklyEmailInput): string {
  const both = input.days.length === 2 && input.days.every((d) => d.cartUrl !== '');
  return `${both ? 'Obojí' : 'Vše'} do košíku Rohlík`;
}

/** Why to shop with the shared button; '' when fewer than two recipes have a shopping list. */
function cartAllHint(input: WeeklyEmailInput): string {
  const lists = input.days.filter((d) => d.cartUrl !== '').length;
  if (lists < 2) return '';
  const recipes = input.days.length === 2 ? 'oba recepty' : 'všechny recepty';
  return `Pro ${recipes} použijte toto tlačítko. Společné suroviny se tak nekoupí dvakrát.`;
}

/** The offer to show; undefined when there is nothing to offer. */
function shownOffer(input: WeeklyEmailInput): WeeklyEmailInput['pantryOffer'] {
  return input.pantryOffer && input.pantryOffer.names.length > 0 ? input.pantryOffer : undefined;
}

function footer(input: WeeklyEmailInput): string {
  const until = input.expiresLabel ? `neděle ${input.expiresLabel}` : 'neděle';
  return `Tlačítka platí do ${until}. Chcete něco změnit? Napište Claudovi.`;
}

function statusLine(recipe: Recipe): string {
  const novinka = recipe.stav === 'novinka';
  const status = `<strong class="${novinka ? 'n' : 't'}" style="font-weight:600;color:${novinka ? LIGHT.novinka : LIGHT.text};">${novinka ? 'Novinka' : 'Ověřeno'}</strong>`;
  let meta = '';
  if (recipe.porce != null) meta += `, ${recipe.porce}${NBSP}${plural(recipe.porce, 'porce', 'porce', 'porcí')}`;
  if (recipe.casMin != null) meta += `, ${recipe.casMin}${NBSP}${plural(recipe.casMin, 'minuta', 'minuty', 'minut')}`;
  return status + escapeHtml(meta);
}

function bandLabel(d: EmailDay): string {
  return `${d.dayLabel} ${nbsp(d.dateLabel)}${d.mealLabel ? `, ${d.mealLabel}` : ''}${d.changed ? ', vyměněno' : ''}`;
}

/** One block of the email. The light colors are inline, so the email stays readable without the style elements. */
function row(classes: string, style: string, content: string): string {
  return `<tr><td class="${classes}" style="${style}font-family:${FONT};font-size:16px;line-height:24px;">${content}</td></tr>`;
}

function ingredientTable(ingredients: string[]): string {
  // Gmail clips long messages and these rows are most of the size, so nothing more goes on a row.
  const rows = ingredients.map((ing, i) => {
    const attrs =
      i < ingredients.length - 1 ? `class="l" style="padding:8px 0;border-bottom:1px solid ${LIGHT.line}"` : 'style="padding:8px 0"';
    return `<tr role="listitem"><td ${attrs}>${escapeHtml(ing)}</td></tr>`;
  });
  return `<table role="list" width="100%" cellpadding="0" cellspacing="0" border="0"><tbody role="presentation">${rows.join('')}</tbody></table>`;
}

function renderDayHtml(d: EmailDay): string {
  const r = d.recipe;
  const pantry = pantryItems(r);

  let html = '';
  html += `<h3 style="margin:0 0 4px;font-size:22px;line-height:28px;font-weight:700;"><a href="${escapeHtml(d.recipeUrl)}" class="t" style="color:${LIGHT.text};text-decoration:underline;">${escapeHtml(r.title)}</a></h3>`;
  html += `<p class="m" style="margin:0;color:${LIGHT.muted};">${statusLine(r)}</p>`;
  if (showIngredients(d)) {
    html += `<h4 style="margin:24px 0 4px;font-size:18px;line-height:24px;font-weight:600;">Ingredience</h4>`;
    if (r.ingredients.length > 0) html += ingredientTable(r.ingredients);
  }
  if (pantry.length > 0) {
    html += `<p class="m" style="margin:24px 0 0;color:${LIGHT.muted};">Ze spíže (do košíku se nepřidává): ${escapeHtml(pantry.join(', '))}</p>`;
  }
  const buttons: string[] = [];
  if (d.cartUrl !== '') buttons.push(button(d.cartUrl, 'Do košíku Rohlík', 'primary'));
  buttons.push(button(d.rerollUrl, 'Jiný recept', 'secondary'));
  html += buttonRow(buttons, 24);

  return (
    row('p band t', `padding:12px 16px;background:${LIGHT.band};color:${LIGHT.text};`, `<h2 style="margin:0;font-size:18px;line-height:24px;font-weight:600;">${escapeHtml(bandLabel(d))}</h2>`) +
    row('p t', `padding:16px 16px 32px;color:${LIGHT.text};`, html)
  );
}

function heading(input: WeeklyEmailInput): string {
  return input.partial ? 'Jídelníček' : 'Jídelníček na týden';
}

function renderSubject(input: WeeklyEmailInput): string {
  const prefix = input.isUpdate ? 'Změna – ' : '';
  if (input.days.length > 3) return `${prefix}Jídelníček: ${input.weekLabel} (${input.days.length} ${input.days.length === 4 ? 'jídla' : 'jídel'})`;
  const items = input.days.map((d) => `${shortDay(d.dayLabel)} ${d.recipe.title}`).join(' · ');
  return `${prefix}Jídelníček: ${items}`;
}

const RESPONSIVE_CSS =
  '@media (max-width:599px){.bt,.bt tbody,.bt tr,.b,.sp{display:block!important;width:100%!important;box-sizing:border-box!important}.sp{height:12px!important}}' +
  '@media (min-width:600px){.p{padding-left:32px!important;padding-right:32px!important}.top{padding-top:32px!important}.b a{padding-left:31px!important;padding-right:31px!important}}';

const MSO_CSS =
  'td,a,h1,h2,h3,h4,p{font-family:Arial,sans-serif!important}td{font-size:16px;line-height:24px}td.p{padding-left:32px!important;padding-right:32px!important}';

/** Outlook marks an element whose text color it changed with data-ogsc and one whose background it changed with data-ogsb. */
function colorRules(p: Palette, withOffer: boolean): { outlook: '[data-ogsc]' | '[data-ogsb]'; css: string }[] {
  const rules: ReturnType<typeof colorRules> = [
    { outlook: '[data-ogsb]', css: `.bg{background-color:${p.bg}!important}` },
    { outlook: '[data-ogsb]', css: `.band{background-color:${p.band}!important}` },
    { outlook: '[data-ogsc]', css: `.t{color:${p.text}!important}` },
    { outlook: '[data-ogsc]', css: `.m{color:${p.muted}!important}` },
    { outlook: '[data-ogsc]', css: `.n{color:${p.novinka}!important}` },
    { outlook: '[data-ogsb]', css: `.l{border-color:${p.line}!important}` },
    { outlook: '[data-ogsb]', css: `.b1{background-color:${p.actionBg}!important;border-color:${p.actionBg}!important}` },
    { outlook: '[data-ogsc]', css: `.b1t{color:${p.actionText}!important}` },
    { outlook: '[data-ogsb]', css: `.b2{background-color:${p.bg}!important;border-color:${p.control}!important}` },
  ];
  if (withOffer) rules.push({ outlook: '[data-ogsb]', css: `.b3{background-color:${p.band}!important;border-color:${p.control}!important}` });
  return rules;
}

/** Separate style elements, because Gmail drops a whole one when it does not understand something in it. */
function styleElements(withOffer: boolean): string {
  const dark = colorRules(DARK, withOffer);
  return (
    `<style>${RESPONSIVE_CSS}</style>` +
    `<style>:root{color-scheme:light dark}@media (prefers-color-scheme:dark){${dark.map((r) => r.css).join('')}}</style>` +
    `<style>${dark.map((r) => `${r.outlook} ${r.css}`).join('')}</style>` +
    `<!--[if mso]><style>${MSO_CSS}</style><![endif]-->`
  );
}

function renderHeaderHtml(input: WeeklyEmailInput): string {
  let html = '';
  html += `<p class="m" style="margin:0 0 4px;color:${LIGHT.muted};">${heading(input)}</p>`;
  html += `<h1 style="margin:0;font-size:28px;line-height:34px;font-weight:700;">${escapeHtml(nbsp(input.weekLabel))}</h1>`;
  if (input.isUpdate) {
    html += `<div class="band t" style="margin:16px 0 0;padding:12px 16px;border-radius:8px;background:${LIGHT.band};color:${LIGHT.text};">Jedno jídlo bylo vyměněno. Ostatní zůstává.</div>`;
  }
  const offer = shownOffer(input);
  if (offer) {
    html += `<div class="band t" style="margin:16px 0 0;padding:16px;border-radius:8px;background:${LIGHT.band};color:${LIGHT.text};">`;
    html += `<h2 style="margin:0 0 8px;font-size:18px;line-height:24px;font-weight:600;">Nově doma</h2>`;
    html += `<p style="margin:0 0 8px;">${escapeHtml(offer.names.join(', '))}</p>`;
    html += `<p class="m" style="margin:0;color:${LIGHT.muted};">Co přidáte do spíže, se znovu nekoupí.</p>`;
    html += `${buttonRow([button(offer.url, 'Vybrat do spíže', 'band')], 8)}</div>`;
  }
  if (input.cartAllUrl !== '') {
    html += buttonRow([button(input.cartAllUrl, cartAllLabel(input), 'primary')], 16);
    const hint = cartAllHint(input);
    if (hint !== '') html += `<p class="m" style="margin:8px 0 0;font-size:14px;line-height:20px;color:${LIGHT.muted};">${hint}</p>`;
  }
  return row('p top t', `padding:24px 16px 32px;color:${LIGHT.text};`, html);
}

function renderConfirmHtml(novinky: WeeklyEmailInput['novinkyToConfirm']): string {
  let html = '';
  html += `<h2 style="margin:0 0 8px;font-size:18px;line-height:24px;font-weight:600;">Vařili jste novinku?</h2>`;
  html += `<p style="margin:0 0 8px;">Pokud chutnala, změňte v Obsidianu u receptu „stav: novinka“ na „stav: overeno“:</p>`;
  novinky.forEach((n, i) => {
    html += `<p style="margin:${i < novinky.length - 1 ? '0 0 8px' : '0'};"><a href="${escapeHtml(n.recipeUrl)}" class="t" style="color:${LIGHT.text};text-decoration:underline;">${escapeHtml(n.title)}</a></p>`;
  });
  return row('p band t', `padding:16px;background:${LIGHT.band};color:${LIGHT.text};`, html);
}

function renderHtml(input: WeeklyEmailInput): string {
  let rows = renderHeaderHtml(input);
  for (const d of input.days) rows += renderDayHtml(d);
  if (input.novinkyToConfirm.length > 0) rows += renderConfirmHtml(input.novinkyToConfirm);
  rows += row('p m', `padding:32px 16px;color:${LIGHT.muted};`, `<p style="margin:0;font-size:14px;line-height:20px;">${escapeHtml(footer(input))}</p>`);

  return (
    `<!doctype html>` +
    `<html lang="cs"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark">` +
    `<title>${escapeHtml(renderSubject(input))}</title>${styleElements(shownOffer(input) !== undefined)}</head>` +
    `<body class="bg" style="margin:0;padding:0;background:${LIGHT.bg};font-family:${FONT};-webkit-text-size-adjust:100%;">` +
    // Classic Outlook ignores max-width, so it gets a table with a fixed width.
    `<!--[if mso]><table role="presentation" width="640" align="center" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->` +
    `<table class="bg" ${LAYOUT_TABLE} width="100%" align="center" style="max-width:640px;margin:0 auto;background:${LIGHT.bg};">${rows}</table>` +
    `<!--[if mso]></td></tr></table><![endif]-->` +
    `</body></html>`
  );
}

function renderText(input: WeeklyEmailInput): string {
  const lines: string[] = [];
  lines.push(`${heading(input)}: ${input.weekLabel}`);
  if (input.isUpdate) lines.push('Jedno jídlo bylo vyměněno. Ostatní zůstává.');
  const offer = shownOffer(input);
  if (offer) {
    lines.push('');
    lines.push(`Nově doma: ${offer.names.join(', ')}`);
    lines.push('Co přidáte do spíže, se znovu nekoupí.');
    lines.push(`Vybrat do spíže: ${offer.url}`);
  }
  if (input.cartAllUrl !== '') {
    lines.push('');
    lines.push(`${cartAllLabel(input)}: ${input.cartAllUrl}`);
    const hint = cartAllHint(input);
    if (hint !== '') lines.push(hint);
  }
  for (const d of input.days) {
    const r = d.recipe;
    lines.push('');
    lines.push(`${d.dayLabel.toUpperCase()} · ${dateLine(d)}`);
    lines.push(r.title);
    lines.push(r.stav === 'novinka' ? 'Novinka' : 'Ověřeno');
    const meta = metaParts(r);
    if (meta.length > 0) lines.push(meta.join(' · '));
    lines.push(`Recept: ${d.recipeUrl}`);
    if (showIngredients(d)) lines.push('Ingredience:');
    for (const ing of r.ingredients) lines.push(`- ${ing}`);
    const pantry = pantryItems(r);
    if (pantry.length > 0) lines.push(`Ze spíže (do košíku se nepřidává): ${pantry.join(', ')}`);
    if (d.cartUrl !== '') lines.push(`Do košíku: ${d.cartUrl}`);
    lines.push(`Jiný recept: ${d.rerollUrl}`);
  }
  if (input.novinkyToConfirm.length > 0) {
    lines.push('');
    lines.push('Vařili jste novinku? Pokud chutnala, změňte v Obsidianu u receptu „stav: novinka“ na „stav: overeno“:');
    for (const n of input.novinkyToConfirm) lines.push(`- ${n.title}: ${n.recipeUrl}`);
  }
  lines.push('');
  lines.push(footer(input));
  return lines.join('\n') + '\n';
}

export function renderWeeklyEmail(input: WeeklyEmailInput): { subject: string; html: string; text: string } {
  return { subject: renderSubject(input), html: renderHtml(input), text: renderText(input) };
}
