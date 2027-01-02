import { describe, expect, it } from 'vitest';
import { lintAll, lintRecipe } from '../../src/recipes/lint.js';
import { ingredientsHash } from '../../src/recipes/parse.js';
import { rotationReady } from '../../src/recipes/schema.js';
import { parseRecipe } from '../../src/recipes/parse.js';

const BODY = `# Kuře na smetaně

[Kuře na smetaně | Web](https://example.com/kure)

Krémové kuře se smetanou, podávejte s rýží.

- **Porce:** 4

### Ingredience

- **500 g kuřecích prsou**
- **300 ml smetany**

*Příloha: rýže*

### Příprava před vařením

Připravte si vše předem.

- [ ] Nakrájejte **500 g kuřecích prsou**
- [x] Odměřte **300 ml smetany**

### Postup

1. Opečte **500 g kuřecích prsou**.
2. Zalijte **300 ml smetany** a podávejte.

![](../_img/kure.png)
`;

function recipe(fm: Record<string, string | null>, body = BODY): string {
  const lines = Object.entries(fm)
    .filter(([, v]) => v !== null)
    .map(([k, v]) => `${k}: ${v}`);
  return `---\n${lines.join('\n')}\n---\n${body}`;
}

const VALID: Record<string, string | null> = {
  stav: 'overeno',
  porce: '4',
  cas_min: '30',
  bilkovina: 'kure',
  omacka: 'smetanova',
  priprava: 'panev',
  kuchyne: 'ceska',
  zdroj: 'https://example.com/kure',
  stitky: '[rychle]',
  nakup: '\n  - "kuřecí prsa | 500 g"\n  - "smetana | 300 ml | nebio"',
  nakup_hash: ingredientsHash(BODY),
};

const PATH = 'recepty/hlavni-jidla/kure.md';
const messages = (raw: string, path = PATH) => lintRecipe(path, raw).map((i) => `${i.level}: ${i.message}`);

describe('lintRecipe', () => {
  it('accepts a fully valid hlavni-jidlo recipe', () => {
    expect(lintRecipe(PATH, recipe(VALID))).toEqual([]);
    expect(rotationReady(parseRecipe(PATH, recipe(VALID)).recipe)).toBe(true);
  });

  it('requires omacka for hlavni-jidlo', () => {
    const msgs = messages(recipe({ ...VALID, omacka: null }));
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatch(/^error: omacka: /);
  });

  it('rejects an unknown key', () => {
    expect(messages(recipe({ ...VALID, foo: 'bar' }))).toEqual(['error: field foo is not used for hlavni-jidlo']);
  });

  it('reports each field the category does not use', () => {
    const napoj = recipe({ stav: 'overeno', porce: '2', bilkovina: 'kure', omacka: 'smetanova' });
    expect(messages(napoj, 'recepty/napoje/kure.md')).toEqual([
      'error: field bilkovina is not used for napoj',
      'error: field omacka is not used for napoj',
    ]);
    expect(messages(recipe({ stav: 'overeno', porce: '2' }), 'recepty/napoje/kure.md')).toEqual([]);
  });

  it('reports a typ key once', () => {
    expect(messages(recipe({ typ: 'hlavni-jidlo', ...VALID }))).toEqual([
      'error: typ is defined by the folder; remove it from the frontmatter',
    ]);
  });

  it('reports a file outside a category folder without schema errors', () => {
    expect(messages(recipe({ ...VALID, foo: 'bar' }), 'recepty/kure.md')).toEqual([
      'error: recipe must be inside a category folder (hlavni-jidla, polevky, salaty, napoje, snidane, svaciny-a-chutovky, prilohy, sladka-jidla-a-dezerty, peceni, vanoce-a-svatky, zavarovani-a-dochucovadla)',
    ]);
  });

  it('warns about images outside ../_img/', () => {
    expect(messages(recipe(VALID, BODY.replace('](../_img/kure.png)', '](img/kure.png)')))).toEqual([
      'warning: images belong in ../_img/',
    ]);
    expect(messages(recipe(VALID, `${BODY}\n![](https://example.com/a.png)\n![](/abs.png)\n`))).toEqual([]);
  });

  it('does not duplicate a parser issue in the schema output', () => {
    expect(messages(recipe({ ...VALID, stav: 'hotovo' }))).toEqual(['error: invalid value for stav: hotovo']);
  });

  it('reports sections out of order', () => {
    const swapped = BODY.replace('### Příprava před vařením', '### TMP').replace('### Postup', '### Příprava před vařením').replace('### TMP', '### Postup');
    const msgs = messages(recipe({ ...VALID, nakup_hash: ingredientsHash(swapped) }, swapped));
    expect(msgs).toContain('error: sections out of order (expected Ingredience, Příprava před vařením, Postup)');
  });

  it('warns about non-checkbox preparation bullets', () => {
    const body = BODY.replace('- [x] Odměřte', '- Odměřte');
    expect(messages(recipe(VALID, body))).toEqual(['warning: preparation items must be checkboxes']);
  });

  it('reports missing sections, title, ordered list and forbidden elements', () => {
    const body = 'Bez nadpisu\n\n### Ingredience\n\n- **1 vejce**\n\n### Postup\n\nUvařte.\n\n> citát\n\n| a | b |\n';
    const msgs = messages(recipe({ ...VALID, nakup_hash: ingredientsHash(body) }, body));
    expect(msgs).toEqual([
      'error: missing # title',
      'error: missing section ### Příprava před vařením',
      'error: Postup must be an ordered list',
      'warning: table not allowed in recipe body',
    ]);
  });

  it('allows a blockquote for an important note', () => {
    const body = BODY.replace('### Postup\n', '### Postup\n\n> **Důležité:** Nikdy nedávejte horkou jíšku do horké polévky.\n');
    expect(messages(recipe({ ...VALID, nakup_hash: ingredientsHash(body) }, body))).toEqual([]);
  });

  it('warns about a stale or missing nakup_hash', () => {
    expect(messages(recipe({ ...VALID, nakup_hash: 'a'.repeat(40) }))).toEqual(['warning: ingredients changed since the last mp enrich']);
    expect(messages(recipe({ ...VALID, nakup_hash: null }))).toEqual(['warning: missing nakup_hash (run mp enrich)']);
  });

  it('lintAll concatenates in file order', () => {
    const issues = lintAll([
      { path: 'recepty/hlavni-jidla/b.md', raw: recipe({ ...VALID, omacka: null }) },
      { path: 'recepty/hlavni-jidla/a.md', raw: '# A\n' },
    ]);
    expect(issues[0]?.slug).toBe('b');
    expect(issues.at(-1)?.slug).toBe('a');
  });
});
