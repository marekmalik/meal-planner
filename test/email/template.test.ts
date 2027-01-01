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
});
