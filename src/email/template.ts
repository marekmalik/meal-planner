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

const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

function shortDay(dayLabel: string): string {
  return dayLabel.slice(0, 2).toLowerCase();
}

function metaParts(recipe: Recipe): string[] {
  const parts: string[] = [];
  if (recipe.porce != null) parts.push(`Porcí: ${recipe.porce}`);
  if (recipe.casMin != null) parts.push(`${recipe.casMin} min`);
  return parts;
}

function pantryItems(recipe: Recipe): string[] {
  return recipe.nakup.filter((n) => n.spiz).map((n) => n.dotaz);
}

function button(href: string, label: string, style: { bg: string; color: string; border?: string }): string {
  const border = style.border ? `border:1px solid ${style.border};` : `border:1px solid ${style.bg};`;
  return (
    `<a href="${escapeHtml(href)}" style="display:inline-block;background:${style.bg};color:${style.color};${border}` +
    `border-radius:50px;padding:12px 22px;font-size:15px;font-weight:600;text-decoration:none;margin:4px 8px 4px 0;">` +
    `${escapeHtml(label)}</a>`
  );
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

function footer(input: WeeklyEmailInput): string {
  const until = input.expiresLabel ? `neděle ${input.expiresLabel}` : 'neděle';
  return `Tlačítka platí do ${until}. Chcete něco změnit? Napište Claudovi.`;
}

function renderDayHtml(d: EmailDay): string {
  const r = d.recipe;
  const eyebrow = `${d.dayLabel} · ${dateLine(d)}`;
  const isNovinka = r.stav === 'novinka';
  const badge = isNovinka
    ? { bg: '#fff4d6', color: '#8a5a00', text: '✨ Novinka' }
    : { bg: '#e6f4ea', color: '#1e6e3d', text: '✓ Ověřeno' };
  const meta = metaParts(r);
  const pantry = pantryItems(r);

  let html = '';
  html += `<p style="margin:0 0 4px;font-size:12px;color:#888888;text-transform:uppercase;letter-spacing:0.06em;">${escapeHtml(eyebrow)}</p>`;
  html += `<h2 style="margin:0 0 8px;font-size:22px;line-height:1.3;"><a href="${escapeHtml(d.recipeUrl)}" style="color:#1a1a1a;text-decoration:none;">${escapeHtml(r.title)}</a></h2>`;
  html += `<p style="margin:0 0 8px;"><span style="display:inline-block;background:${badge.bg};color:${badge.color};border-radius:50px;padding:3px 10px;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;">${badge.text}</span></p>`;
  if (meta.length > 0) {
    html += `<p style="margin:0 0 12px;font-size:14px;color:#555555;">${escapeHtml(meta.join(' · '))}</p>`;
  }
  if (showIngredients(d)) {
    html += `<h3 style="margin:16px 0 6px;font-size:16px;">Ingredience</h3>`;
    html += `<ul style="margin:0 0 12px;padding-left:20px;font-size:14px;line-height:1.6;color:#333333;">`;
    for (const ing of r.ingredients) html += `<li>${escapeHtml(ing)}</li>`;
    html += `</ul>`;
  }
  if (pantry.length > 0) {
    html += `<p style="margin:0 0 12px;font-size:13px;color:#888888;">Ze spíže (do košíku se nepřidává): ${escapeHtml(pantry.join(', '))}</p>`;
  }
  html += `<p style="margin:12px 0 0;">`;
  if (d.cartUrl !== '') html += button(d.cartUrl, '🛒 Do košíku Rohlík', { bg: '#16a34a', color: '#ffffff' });
  html += button(d.rerollUrl, '🔄 Jiný recept', { bg: '#ffffff', color: '#1a1a1a', border: '#e0e0e0' });
  html += `</p>`;
  return html;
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

function renderHtml(input: WeeklyEmailInput): string {
  let card = '';
  card += `<p style="margin:0 0 4px;font-size:12px;color:#888888;text-transform:uppercase;letter-spacing:0.08em;">${heading(input)}</p>`;
  card += `<h1 style="margin:0 0 16px;font-size:26px;line-height:1.25;">${escapeHtml(input.weekLabel)}</h1>`;
  if (input.isUpdate) {
    card += `<p style="margin:0 0 16px;background:#fff4d6;color:#8a5a00;border-radius:8px;padding:10px 14px;font-size:14px;">Jedno jídlo bylo vyměněno. Ostatní zůstává.</p>`;
  }
  if (input.cartAllUrl !== '') {
    card += `<p style="margin:0 0 24px;">${button(input.cartAllUrl, `🛒 ${cartAllLabel(input)}`, { bg: '#1a1a1a', color: '#ffffff' })}</p>`;
  }

  input.days.forEach((d, i) => {
    card += renderDayHtml(d);
    if (i < input.days.length - 1) {
      card += `<hr style="border:none;border-top:1px solid #eeeeee;margin:28px 0;">`;
    }
  });

  if (input.novinkyToConfirm.length > 0) {
    card += `<div style="margin:28px 0 0;background:#f6f6f6;border-radius:8px;padding:14px 16px;font-size:14px;color:#333333;">`;
    card += `<p style="margin:0 0 8px;">Vařili jste novinku? Pokud chutnala, změňte v Obsidianu u receptu „stav: novinka“ na „stav: overeno“:</p>`;
    card += `<ul style="margin:0;padding-left:20px;">`;
    for (const n of input.novinkyToConfirm) {
      card += `<li><a href="${escapeHtml(n.recipeUrl)}" style="color:#1a1a1a;">${escapeHtml(n.title)}</a></li>`;
    }
    card += `</ul></div>`;
  }

  card += `<p style="margin:28px 0 0;font-size:12px;color:#999999;">${escapeHtml(footer(input))}</p>`;

  return (
    `<!doctype html>` +
    `<html lang="cs"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<title>${escapeHtml(renderSubject(input))}</title></head>` +
    `<body style="margin:0;padding:0;background:#f6f6f6;font-family:${FONT};color:#1a1a1a;">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f6f6f6;">` +
    `<tr><td align="center" style="padding:24px 12px;">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;background:#ffffff;border-radius:12px;">` +
    `<tr><td style="padding:32px;font-family:${FONT};">${card}</td></tr>` +
    `</table></td></tr></table></body></html>`
  );
}

function renderText(input: WeeklyEmailInput): string {
  const lines: string[] = [];
  lines.push(`${heading(input)}: ${input.weekLabel}`);
  if (input.isUpdate) lines.push('Jedno jídlo bylo vyměněno. Ostatní zůstává.');
  if (input.cartAllUrl !== '') {
    lines.push('');
    lines.push(`${cartAllLabel(input)}: ${input.cartAllUrl}`);
  }
  for (const d of input.days) {
    const r = d.recipe;
    lines.push('');
    lines.push(`${d.dayLabel.toUpperCase()} · ${dateLine(d)}`);
    lines.push(r.title);
    lines.push(r.stav === 'novinka' ? '✨ Novinka' : '✓ Ověřeno');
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
