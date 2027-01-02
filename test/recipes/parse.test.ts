import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { categoryFromPath, ingredientsHash, ingredientsSection, parseRecipe, splitFrontmatter } from '../../src/recipes/parse.js';

const FIXTURES = join(import.meta.dirname, '../fixtures/recepty');
const fixture = (rel: string) => readFileSync(join(FIXTURES, rel), 'utf8');

const FOLDER_ERROR = 'recipe must be inside a category folder (hlavni-jidla, polevky, salaty, napoje, snidane, svaciny-a-chutovky, prilohy, sladka-jidla-a-dezerty, peceni, vanoce-a-svatky, zavarovani-a-dochucovadla)';

describe('categoryFromPath', () => {
  it('maps the folder directly above the file to its category', () => {
    expect(categoryFromPath('recepty/hlavni-jidla/kure.md')).toBe('hlavni-jidlo');
    expect(categoryFromPath('recepty/snidane-a-svaciny/palacinky.md')).toBe('snidane-a-svacina');
    expect(categoryFromPath('recepty/napoje/caj.md')).toBe('napoj');
    expect(categoryFromPath('recepty/snidane/vafle.md')).toBe('snidane');
    expect(categoryFromPath('recepty/svaciny-a-chutovky/hummus.md')).toBe('svacina');
    expect(categoryFromPath('recepty/prilohy/naan.md')).toBe('priloha');
    expect(categoryFromPath('recepty/sladka-jidla-a-dezerty/palacinky.md')).toBe('dezert');
    expect(categoryFromPath('recepty/peceni/muffiny.md')).toBe('peceni');
    expect(categoryFromPath('recepty/vanoce-a-svatky/vanocka.md')).toBe('svatky');
    expect(categoryFromPath('recepty/zavarovani-a-dochucovadla/pesto.md')).toBe('zavarenina');
    expect(categoryFromPath('polevky/vyvar.md')).toBe('polevka');
    expect(categoryFromPath('zaklady/vyvar.md')).toBeNull();
  });

  it('returns null outside a category folder', () => {
    expect(categoryFromPath('recepty/kure.md')).toBeNull();
    expect(categoryFromPath('kure.md')).toBeNull();
    expect(categoryFromPath('recepty/_img/kure.md')).toBeNull();
    expect(categoryFromPath('recepty/hlavni-jidlo/kure.md')).toBeNull();
    expect(categoryFromPath('recepty/hlavni-jidla/extra/kure.md')).toBeNull();
  });
});

describe('parseRecipe on fixtures', () => {
  const files = readdirSync(FIXTURES, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.md'));

  it('has 22 fixtures', () => {
    expect(files).toHaveLength(22);
  });

  it.each(files)('parses %s without throwing', (file) => {
    const { recipe, issues } = parseRecipe(`recepty/${file}`, fixture(file));
    expect(recipe.title.length).toBeGreaterThan(0);
    expect(recipe.slug).toBe(file.split('/').pop()!.slice(0, -3));
    expect(recipe.typ).not.toBeNull();
    expect(issues.map((i) => i.message)).not.toContain(FOLDER_ERROR);
  });

  it('parses palacinky.md', () => {
    const path = 'recepty/snidane-a-svaciny/palacinky.md';
    const { recipe, issues } = parseRecipe(path, fixture('snidane-a-svaciny/palacinky.md'));
    expect(recipe).toMatchObject({ typ: 'snidane-a-svacina', stav: 'overeno', porce: 4, title: 'Palačinky', path });
    expect(recipe.ingredients).toContain('140 g pšeničné hladké mouky');
    expect(issues).toEqual([]);
  });

  it('reports missing frontmatter for the pre-migration chana-masala.md', () => {
    const { recipe, issues } = parseRecipe('recepty/hlavni-jidla/chana-masala.md', readFileSync(join(import.meta.dirname, '../fixtures/legacy/hlavni-jidla/chana-masala.md'), 'utf8'));
    expect(issues.map((i) => i.message)).toContain('missing frontmatter');
    expect(recipe.typ).toBe('hlavni-jidlo');
    expect(recipe.stitky).toEqual([]);
  });

  it('collects bullets from all sub-groups and drops the side dish', () => {
    const { recipe } = parseRecipe(
      'recepty/hlavni-jidla/kremove-citronovo-peprove-kure.md',
      fixture('hlavni-jidla/kremove-citronovo-peprove-kure.md'),
    );
    expect(recipe.ingredients.length).toBe(17);
    expect(recipe.ingredients.some((i) => i.startsWith('Příloha') || i.startsWith('*Příloha'))).toBe(false);
  });
});

describe('category from the folder', () => {
  const raw = '---\nstav: overeno\nporce: 2\n---\n# X\n';

  it('reports a file outside a category folder', () => {
    const { recipe, issues } = parseRecipe('recepty/x.md', raw);
    expect(recipe.typ).toBeNull();
    expect(issues).toEqual([{ slug: 'x', level: 'error', message: FOLDER_ERROR }]);
  });

  it('reports a typ key and ignores it', () => {
    const { recipe, issues } = parseRecipe('recepty/polevky/x.md', `---\ntyp: hlavni-jidlo\nstav: overeno\nporce: 2\n---\n# X\n`);
    expect(recipe.typ).toBe('polevka');
    expect(issues).toEqual([{ slug: 'x', level: 'error', message: 'typ is defined by the folder; remove it from the frontmatter' }]);
  });
});

describe('frontmatter fields', () => {
  it('maps fields and reports invalid values', () => {
    const raw = [
      '---',
      'stav: hotovo',
      'porce: 0',
      'cas_min: 25',
      'bilkovina: kure',
      'kuchyne: 5',
      'stitky: [rychle]',
      'nakup:',
      '  - "kuřecí prsa | 500 g"',
      '  - " | 1 ks"',
      '  - 42',
      'nakup_hash: abc',
      '---',
      '# Test',
    ].join('\n');
    const { recipe, issues } = parseRecipe('recepty/hlavni-jidla/test.md', raw);
    expect(recipe).toMatchObject({ typ: 'hlavni-jidlo', stav: null, porce: null, casMin: 25, bilkovina: 'kure', kuchyne: null, stitky: ['rychle'], nakupHash: 'abc' });
    expect(recipe.nakup).toHaveLength(1);
    expect(issues).toEqual([
      { slug: 'test', level: 'error', message: 'invalid value for stav: hotovo' },
      { slug: 'test', level: 'warning', message: 'invalid porce: 0' },
      { slug: 'test', level: 'error', message: 'nakup[1]: missing query' },
      { slug: 'test', level: 'error', message: 'nakup[2]: not a string' },
    ]);
  });

  it('reports invalid YAML without throwing', () => {
    const { recipe, issues } = parseRecipe('recepty/hlavni-jidla/bad.md', '---\nstav: [oops\n---\n# Bad\n');
    expect(recipe.title).toBe('Bad');
    expect(issues[0]?.message).toMatch(/^invalid YAML: /);
  });

  it('splits CRLF frontmatter', () => {
    const r = splitFrontmatter('---\r\ntyp: snidane\r\n---\r\n# X\r\n');
    expect(r).toEqual({ data: { typ: 'snidane' }, body: '# X\n', error: null });
  });
});

describe('ingredientsHash', () => {
  const body = '# T\n\n### Ingredience\n\n- **100 g mouky**  \n- **1 vejce**\n\n### Postup\n\n1. Smíchejte.\n';

  it('extracts the section', () => {
    expect(ingredientsSection(body)).toBe('- **100 g mouky**\n- **1 vejce**');
    expect(ingredientsSection('# T\n')).toBeNull();
    expect(ingredientsHash('# T\n')).toBeNull();
  });

  it('is stable and changes with one bullet', () => {
    const h = ingredientsHash(body);
    expect(h).toMatch(/^[0-9a-f]{40}$/);
    expect(ingredientsHash(body)).toBe(h);
    expect(ingredientsHash(body.replace('1 vejce', '2 vejce'))).not.toBe(h);
    expect(ingredientsHash(body.replace('### Postup\n\n1. Smíchejte.', '### Postup\n\n1. Jinak.'))).toBe(h);
  });
});
