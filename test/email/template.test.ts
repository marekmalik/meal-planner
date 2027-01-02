import { describe, expect, it } from 'vitest';
import { DARK, LIGHT } from '../../src/design/tokens.js';
import { sampleEmailInput } from '../../src/email/sample.js';
import { escapeHtml, renderWeeklyEmail } from '../../src/email/template.js';

describe('renderWeeklyEmail', () => {
  it('contains both titles, all per-day URLs, badges and the pantry line', () => {
    const input = sampleEmailInput();
    const { html, text } = renderWeeklyEmail(input);
    expect(html).toContain('<!doctype html>');
    expect(html).toContain('lang="cs"');
    expect(html).toContain(escapeHtml(input.cartAllUrl));
    for (const d of input.days) {
      expect(html).toContain(escapeHtml(d.recipe.title));
      expect(html).toContain(escapeHtml(d.recipeUrl));
      expect(html).toContain(escapeHtml(d.cartUrl));
      expect(html).toContain(escapeHtml(d.rerollUrl));
      expect(text).toContain(d.recipe.title);
      expect(text).toContain(`Do košíku: ${d.cartUrl}`);
      expect(text).toContain(`Jiný recept: ${d.rerollUrl}`);
    }
    expect(html).toContain('Novinka');
    expect(html).toContain('Ověřeno');
    expect(html).toContain('Ze spíže (do košíku se nepřidává): sůl');
    expect(html).toContain(', 4\u00a0porce, 20\u00a0minut');
    expect(html).toContain('Vařili jste novinku?');
    expect(html).toContain('Tlačítka platí do neděle. Chcete něco změnit? Napište Claudovi.');
    const bands = renderWeeklyEmail({ ...input, novinkyToConfirm: [] }).html;
    expect(bands.match(/<td class="p band t"[^>]*><h2/g)).toHaveLength(2);
    expect(text).toContain('ČTVRTEK · 29. října');
    expect(text.indexOf(input.cartAllUrl)).toBeLessThan(text.indexOf('ČTVRTEK'));
  });

  it('escapes a title containing <script>', () => {
    const input = sampleEmailInput();
    input.days[0]!.recipe.title = 'Kuře <script>alert(1)</script>';
    const { html } = renderWeeklyEmail(input);
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('formats the subject with and without isUpdate', () => {
    const input = sampleEmailInput();
    const [a, b] = input.days.map((d) => d.recipe.title);
    expect(renderWeeklyEmail(input).subject).toBe(`Jídelníček: čt ${a} · so ${b}`);
    input.isUpdate = true;
    input.days[1]!.changed = true;
    const upd = renderWeeklyEmail(input);
    expect(upd.subject).toBe(`Změna – Jídelníček: čt ${a} · so ${b}`);
    expect(upd.html).toContain('Jedno jídlo bylo vyměněno. Ostatní zůstává.');
    expect(upd.html).toContain('Sobota 31.\u00a0října, vyměněno');
  });

  it('shows the meal label after the date in both outputs', () => {
    const input = sampleEmailInput();
    input.days[0]!.mealLabel = 'polévka';
    input.days[1]!.mealLabel = 'hlavní jídlo';
    input.days[1]!.changed = true;
    const { html, text } = renderWeeklyEmail(input);
    expect(html).toContain('Čtvrtek 29.\u00a0října, polévka<');
    expect(html).toContain('Sobota 31.\u00a0října, hlavní jídlo, vyměněno<');
    expect(text).toContain('ČTVRTEK · 29. října · polévka\n');
    expect(text).toContain('SOBOTA · 31. října · hlavní jídlo · vyměněno\n');
  });

  it('leaves out an empty ingredient list only for a labeled meal', () => {
    const input = sampleEmailInput();
    for (const d of input.days) d.recipe.ingredients = [];
    input.days[0]!.mealLabel = 'polévka';
    const { html, text } = renderWeeklyEmail(input);
    expect(html.match(/>Ingredience</g)).toHaveLength(1);
    expect(text.match(/^Ingredience:$/gm)).toHaveLength(1);
  });

  it('has no cart button for a meal without a shopping list', () => {
    const input = sampleEmailInput();
    input.days[0]!.cartUrl = '';
    const { html, text } = renderWeeklyEmail(input);
    expect(html).not.toContain('href=""');
    expect(html.match(/Do košíku Rohlík/g)).toHaveLength(1);
    expect(html.match(/Jiný recept/g)).toHaveLength(2);
    expect(text.match(/^Do košíku:/gm)).toHaveLength(1);
    expect(text).toContain(`Do košíku: ${input.days[1]!.cartUrl}`);
    expect(html).toContain('Vše do košíku Rohlík');
  });

  it('has no "all" button without any shopping list', () => {
    const input = sampleEmailInput();
    input.cartAllUrl = '';
    for (const d of input.days) d.cartUrl = '';
    const { html, text } = renderWeeklyEmail(input);
    expect(html).not.toContain('do košíku Rohlík');
    expect(text).not.toContain('do košíku Rohlík');
    expect(text).toContain(`Jídelníček na týden: ${input.weekLabel}\n\nČTVRTEK`);
  });

  it('names the "all" button by the number of meals', () => {
    const input = sampleEmailInput();
    const two = renderWeeklyEmail(input);
    expect(two.html).toContain('Obojí do košíku Rohlík');
    expect(two.text).toContain(`Obojí do košíku Rohlík: ${input.cartAllUrl}`);
    input.days.push({ ...input.days[1]!, day: 'sun', dayLabel: 'Neděle', dateLabel: '1. listopadu' });
    const three = renderWeeklyEmail(input);
    expect(three.html).toContain('Vše do košíku Rohlík');
    expect(three.text).toContain(`Vše do košíku Rohlík: ${input.cartAllUrl}`);
    expect(three.html + three.text).not.toContain('Obojí');
  });

  it('explains the "all" button only when at least two recipes have a shopping list', () => {
    const why = 'použijte toto tlačítko. Společné suroviny se tak nekoupí dvakrát.';
    const input = sampleEmailInput();
    const two = renderWeeklyEmail(input);
    expect(two.html).toContain(`Pro oba recepty ${why}`);
    expect(two.text).toContain(`${input.cartAllUrl}\nPro oba recepty ${why}\n`);
    const three = renderWeeklyEmail({ ...input, days: [...input.days, { ...input.days[1]!, day: 'sun' }] });
    expect(three.html).toContain(`Pro všechny recepty ${why}`);
    input.days[0]!.cartUrl = '';
    const one = renderWeeklyEmail(input);
    expect(one.html + one.text).not.toContain(why);
  });

  it('shortens the subject for more than three meals', () => {
    const input = sampleEmailInput();
    input.days = [...input.days, ...input.days];
    expect(renderWeeklyEmail(input).subject).toBe('Jídelníček: 26. října – 1. listopadu (4 jídla)');
    input.isUpdate = true;
    expect(renderWeeklyEmail(input).subject).toBe('Změna – Jídelníček: 26. října – 1. listopadu (4 jídla)');
  });

  it('puts the expiry date into the footer', () => {
    const { html, text } = renderWeeklyEmail({ ...sampleEmailInput(), expiresLabel: '1. listopadu' });
    const footer = 'Tlačítka platí do neděle 1. listopadu. Chcete něco změnit? Napište Claudovi.';
    expect(html).toContain(footer);
    expect(text).toContain(footer);
  });

  it('has no emoji or check mark in either output', () => {
    const { html, text } = renderWeeklyEmail(sampleEmailInput());
    expect(html).not.toMatch(/\p{Extended_Pictographic}|✓/u);
    expect(text).not.toMatch(/\p{Extended_Pictographic}|✓/u);
  });

  it.each([
    [1, 1, ', 1\u00a0porce, 1\u00a0minuta<'],
    [3, 4, ', 3\u00a0porce, 4\u00a0minuty<'],
    [6, 30, ', 6\u00a0porcí, 30\u00a0minut<'],
  ])('inflects %i portions and %i minutes', (porce, casMin, expected) => {
    const input = sampleEmailInput();
    Object.assign(input.days[0]!.recipe, { porce, casMin });
    expect(renderWeeklyEmail(input).html).toContain(expected);
  });

  it('carries the dark colors for the media query and for Outlook', () => {
    const { html } = renderWeeklyEmail(sampleEmailInput());
    for (const part of ['prefers-color-scheme:dark', '[data-ogsc]', '[data-ogsb]', 'name="color-scheme"', ...Object.values(DARK)]) {
      expect(html).toContain(part);
    }
  });

  it('keeps the light colors without the style elements', () => {
    const html = renderWeeklyEmail(sampleEmailInput()).html.replace(/<style>[\s\S]*?<\/style>/g, '');
    expect(html).not.toContain('<style');
    for (const color of [LIGHT.text, LIGHT.actionBg, LIGHT.actionText]) expect(html).toContain(color);
  });

  it('stays under the size where Gmail clips a message', () => {
    const input = sampleEmailInput();
    const link = (name: string) => `https://example.invalid/a/${name}`.padEnd(300, 'x');
    const ingredients = Array.from({ length: 18 }, () => '1 polévková lžíce čerstvého česneku, nasekaného nadrobno');
    input.cartAllUrl = link('cart-all');
    input.days = Array.from({ length: 14 }, (_, i) => {
      const d = input.days[i % 2]!;
      return { ...d, recipe: { ...d.recipe, ingredients }, cartUrl: link(`cart-${i}`), rerollUrl: link(`reroll-${i}`) };
    });
    const { html } = renderWeeklyEmail(input);
    expect(Buffer.byteLength(html)).toBeLessThan(100_000);
    const styles = html.match(/<style>[\s\S]*?<\/style>/g)!;
    expect(styles).toHaveLength(4);
    expect(Buffer.byteLength(styles.join(''))).toBeLessThan(16_000);
  });

  it('has no line under the last ingredient', () => {
    const input = sampleEmailInput();
    const { html } = renderWeeklyEmail(input);
    for (const d of input.days) {
      const [first, last] = [d.recipe.ingredients[0]!, d.recipe.ingredients.at(-1)!].map(escapeHtml);
      expect(html).toContain(`border-bottom:1px solid ${LIGHT.line}">${first}</td>`);
      expect(html).toContain(`<td style="padding:8px 0">${last}</td>`);
    }
  });
});

describe('pantry offer', () => {
  const pantryOffer = { names: ['dijonská hořčice', 'sójová omáčka'], url: 'https://example.com/a/pantry?x=1&y=2' };

  it('shows the names and the link in both outputs', () => {
    const { html, text } = renderWeeklyEmail({ ...sampleEmailInput(), pantryOffer });
    expect(html).toContain('>Nově doma</h2>');
    expect(html).toContain('>dijonská hořčice, sójová omáčka</p>');
    expect(html).toContain(`href="${escapeHtml(pantryOffer.url)}"`);
    expect(text).toContain(
      `\n\nNově doma: dijonská hořčice, sójová omáčka\nCo přidáte do spíže, se znovu nekoupí.\nVybrat do spíže: ${pantryOffer.url}\n`,
    );
  });

  it('comes after the week label and before the "all" button', () => {
    const input = { ...sampleEmailInput(), pantryOffer };
    const { html, text } = renderWeeklyEmail(input);
    for (const [out, week, cartAll] of [
      [html, '</h1>', escapeHtml(input.cartAllUrl)],
      [text, input.weekLabel, input.cartAllUrl],
    ] as const) {
      const block = out.indexOf('Nově doma');
      expect(out.indexOf(week)).toBeGreaterThan(-1);
      expect(block).toBeGreaterThan(out.indexOf(week));
      expect(out.indexOf(cartAll)).toBeGreaterThan(block);
    }
  });

  it('adds the dark button color only with the offer', () => {
    expect(renderWeeklyEmail({ ...sampleEmailInput(), pantryOffer }).html).toContain('.b3{');
    expect(renderWeeklyEmail(sampleEmailInput()).html).not.toContain('.b3{');
  });

  it('changes nothing when there is no name to offer', () => {
    const empty = { ...sampleEmailInput(), pantryOffer: { names: [], url: 'https://example.com/a/x' } };
    expect(renderWeeklyEmail(empty)).toEqual(renderWeeklyEmail(sampleEmailInput()));
  });

  it('escapes a name containing <script>', () => {
    const offer = { ...pantryOffer, names: ['<script>alert(1)</script>'] };
    const { html } = renderWeeklyEmail({ ...sampleEmailInput(), pantryOffer: offer });
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });
});
