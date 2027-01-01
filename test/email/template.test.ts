import { describe, expect, it } from 'vitest';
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
    expect(html).toContain('✨ Novinka');
    expect(html).toContain('✓ Ověřeno');
    expect(html).toContain('Ze spíže (do košíku se nepřidává): sůl');
    expect(html).toContain('Porcí: 4 · 20 min');
    expect(html).toContain('Vařili jste novinku?');
    expect(html).toContain('Tlačítka platí do neděle. Chcete něco změnit? Napište Claudovi.');
    expect(html.match(/<hr/g)?.length).toBe(1);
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
    expect(upd.html).toContain('Sobota · 31. října · vyměněno');
  });

  it('shows the meal label after the date in both outputs', () => {
    const input = sampleEmailInput();
    input.days[0]!.mealLabel = 'polévka';
    input.days[1]!.mealLabel = 'hlavní jídlo';
    input.days[1]!.changed = true;
    const { html, text } = renderWeeklyEmail(input);
    expect(html).toContain('Čtvrtek · 29. října · polévka<');
    expect(html).toContain('Sobota · 31. října · hlavní jídlo · vyměněno<');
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
    expect(html.match(/🛒 Do košíku Rohlík/g)).toHaveLength(1);
    expect(html.match(/🔄 Jiný recept/g)).toHaveLength(2);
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
    expect(html).not.toContain('<p style="margin:0 0 24px;">');
    expect(text).not.toContain('do košíku Rohlík');
    expect(text).toContain(`Jídelníček na týden: ${input.weekLabel}\n\nČTVRTEK`);
  });

  it('names the "all" button by the number of meals', () => {
    const input = sampleEmailInput();
    const two = renderWeeklyEmail(input);
    expect(two.html).toContain('🛒 Obojí do košíku Rohlík');
    expect(two.text).toContain(`Obojí do košíku Rohlík: ${input.cartAllUrl}`);
    input.days.push({ ...input.days[1]!, day: 'sun', dayLabel: 'Neděle', dateLabel: '1. listopadu' });
    const three = renderWeeklyEmail(input);
    expect(three.html).toContain('🛒 Vše do košíku Rohlík');
    expect(three.text).toContain(`Vše do košíku Rohlík: ${input.cartAllUrl}`);
    expect(three.html + three.text).not.toContain('Obojí');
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
});
