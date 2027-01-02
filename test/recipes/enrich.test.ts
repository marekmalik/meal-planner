import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { enrichRecipe, needsEnrich, type EnrichLlm } from '../../src/recipes/enrich.js';
import { lintRecipe } from '../../src/recipes/lint.js';
import { ingredientsHash, parseRecipe, splitFrontmatter } from '../../src/recipes/parse.js';

// Pre-migration recipes: enrich is meant for files that still lack fields.
const FIXTURES = join(import.meta.dirname, '../fixtures/legacy');
const fixture = (rel: string) => readFileSync(join(FIXTURES, rel), 'utf8');

const CHANA = 'hlavni-jidla/chana-masala.md';
const CHANA_PATH = `recepty/${CHANA}`;
const KURE = 'hlavni-jidla/kremove-citronovo-peprove-kure.md';
const KURE_PATH = `recepty/${KURE}`;
const CAJ = 'napoje/cibulovy-caj-proti-kasli-a-nachlazeni.md';
const CAJ_PATH = `recepty/${CAJ}`;

function fakeLlm(output: Record<string, unknown>): EnrichLlm & { prompts: string[]; schemas: object[] } {
  const prompts: string[] = [];
  const schemas: object[] = [];
  return {
    prompts,
    schemas,
    async complete(prompt, toolSchema) {
      prompts.push(prompt);
      schemas.push(toolSchema);
      return output;
    },
  };
}

const MODEL_OUTPUT = {
  stav: 'novinka',
  porce: 4,
  cas_min: 35,
  bilkovina: 'lusteniny',
  omacka: 'kokosova',
  priprava: 'hrnec',
  kuchyne: 'indická',
  nakup: ['cizrna vařená | 400 g | nebio', 'kokosové mléko | 400 ml | nebio', 'cibule | 1 ks', 'sůl jemná | spiz'],
};

describe('enrichRecipe', () => {
  it('fills a full frontmatter for a recipe without one', async () => {
    const raw = fixture(CHANA);
    const result = await enrichRecipe(raw, CHANA_PATH, fakeLlm(MODEL_OUTPUT));
    const { recipe, issues } = parseRecipe(CHANA_PATH, result.raw);
    expect(issues.filter((i) => i.level === 'error')).toEqual([]);
    expect(recipe.typ).toBe('hlavni-jidlo');
    expect(recipe.stav).toBe('novinka');
    expect(recipe.porce).toBe(4);
    expect(recipe.casMin).toBe(35);
    expect(recipe.bilkovina).toBe('lusteniny');
    expect(recipe.omacka).toBe('kokosova');
    expect(recipe.nakup).toHaveLength(4);
    expect(recipe.nakupHash).toBe(ingredientsHash(raw));
    expect(recipe.nakupHash).toMatch(/^[0-9a-f]{40}$/);
    expect(result.warnings).toContain('stav defaulted to novinka – please confirm');
    expect(result.changed).toBe(true);
    expect(result.changes.some((c) => c.startsWith('bilkovina: '))).toBe(true);
    expect(result.raw.startsWith('---\nstav: novinka\nporce: 4\ncas_min: 35\n')).toBe(true);
    expect(result.raw).not.toContain('typ:');
  });

  it('keeps the body byte-for-byte', async () => {
    const raw = fixture(CHANA);
    const result = await enrichRecipe(raw, CHANA_PATH, fakeLlm(MODEL_OUTPUT));
    expect(splitFrontmatter(result.raw).body).toBe(raw);
    expect(result.raw.endsWith(raw)).toBe(true);

    const withFm = fixture(KURE);
    const r2 = await enrichRecipe(withFm, KURE_PATH, fakeLlm(MODEL_OUTPUT));
    expect(splitFrontmatter(r2.raw).body).toBe(splitFrontmatter(withFm).body);
  });

  it('keeps existing values without force', async () => {
    const raw = fixture(KURE);
    const result = await enrichRecipe(raw, KURE_PATH, fakeLlm({ ...MODEL_OUTPUT, porce: 2, stav: 'archiv' }));
    const { recipe } = parseRecipe(KURE_PATH, result.raw);
    expect(recipe.porce).toBe(4);
    expect(recipe.stav).toBe('overeno');
    expect(recipe.typ).toBe('hlavni-jidlo');
    expect(recipe.casMin).toBe(35);
    expect(result.warnings).not.toContain('stav defaulted to novinka – please confirm');
  });

  it('replaces values with force but never stav', async () => {
    const raw = fixture(KURE);
    const result = await enrichRecipe(
      raw,
      KURE_PATH,
      fakeLlm({ ...MODEL_OUTPUT, porce: 2, stav: 'archiv' }),
      { force: true },
    );
    const { recipe } = parseRecipe(KURE_PATH, result.raw);
    expect(recipe.porce).toBe(2);
    expect(recipe.stav).toBe('overeno');
  });

  it('drops an invalid nakup entry with a warning', async () => {
    const raw = fixture(CHANA);
    const result = await enrichRecipe(
      raw,
      CHANA_PATH,
      fakeLlm({ ...MODEL_OUTPUT, nakup: ['cibule | 1 ks', 'mrkev | 2 hrsti'] }),
    );
    const { recipe } = parseRecipe(CHANA_PATH, result.raw);
    expect(recipe.nakup.map((n) => n.raw)).toEqual(['cibule | 1 ks']);
    expect(result.warnings).toContain('dropped nakup entry "mrkev | 2 hrsti": unknown part "2 hrsti"');
  });

  it('includes existing values in the prompt', async () => {
    const llm = fakeLlm(MODEL_OUTPUT);
    await enrichRecipe(fixture(KURE), KURE_PATH, llm);
    expect(llm.prompts[0]).toContain('keep these unless clearly wrong');
    expect(llm.prompts[0]).toContain('stav: overeno');
    expect(llm.prompts[0]).toContain('Category: hlavni-jidlo (folder hlavni-jidla)');
  });

  it('limits a napoj to its own fields', async () => {
    const llm = fakeLlm({ ...MODEL_OUTPUT, porce: 3 });
    const result = await enrichRecipe(fixture(CAJ), CAJ_PATH, llm);
    const schema = llm.schemas[0] as { properties: Record<string, unknown>; required: string[] };
    expect(Object.keys(schema.properties).sort()).toEqual(['porce', 'stav', 'zdroj']);
    expect(schema.required).toEqual(['stav', 'porce']);
    expect(llm.prompts[0]).toContain('Category: napoj (folder napoje)');
    expect(llm.prompts[0]).not.toContain('nakup rules');
    expect(llm.prompts[0]).not.toContain('bilkovina');
    const fm = splitFrontmatter(result.raw).data!;
    expect(fm).toEqual({ stav: 'novinka', porce: 2 });
    expect(result.raw).not.toContain('nakup');
    expect(lintRecipe(CAJ_PATH, result.raw).filter((i) => i.level === 'error')).toEqual([]);
  });

  it('drops a typ key and keeps fields the category does not use', async () => {
    const raw = '---\ntyp: polevka\nstav: overeno\nporce: 2\nomacka: smetanova\n---\n# X\n';
    const result = await enrichRecipe(raw, 'recepty/napoje/x.md', fakeLlm({}));
    expect(result.raw.startsWith('---\nstav: overeno\nporce: 2\nomacka: smetanova\n---\n')).toBe(true);
    expect(result.changes).toContain('typ: polevka → (none)');
  });

  it('refuses a recipe outside a category folder', async () => {
    await expect(enrichRecipe('# X\n', 'recepty/x.md', fakeLlm(MODEL_OUTPUT))).rejects.toThrow(
      'Cannot enrich a recipe outside a category folder: recepty/x.md',
    );
  });
});

describe('needsEnrich', () => {
  const noFrontmatter = [
    'hlavni-jidla/chana-masala.md',
    'hlavni-jidla/hovezi-zadni-ala-licka-z-pomaleho-hrnce.md',
    'hlavni-jidla/pecena-zelenina-s-noky-a-pestem.md',
  ];

  it.each(noFrontmatter)('is true for %s without frontmatter', (name) => {
    expect(needsEnrich(fixture(name), `recepty/${name}`)).toBe(true);
  });

  it('uses the required fields of the category', () => {
    expect(needsEnrich(fixture(CAJ), CAJ_PATH)).toBe(false);
    expect(needsEnrich('---\nstav: overeno\nporce: 2\n---\n# X\n', 'recepty/hlavni-jidla/x.md')).toBe(true);
  });

  it('is false outside a category folder', () => {
    expect(needsEnrich('# X\n', 'recepty/x.md')).toBe(false);
  });

  it('is false after enrich', async () => {
    const result = await enrichRecipe(fixture(CHANA), CHANA_PATH, fakeLlm(MODEL_OUTPUT));
    expect(needsEnrich(result.raw, CHANA_PATH)).toBe(false);
  });

  it('is true when the ingredients hash is stale', async () => {
    const result = await enrichRecipe(fixture(CHANA), CHANA_PATH, fakeLlm(MODEL_OUTPUT));
    expect(needsEnrich(result.raw.replace('400 g vařené cizrny', '500 g vařené cizrny'), CHANA_PATH)).toBe(true);
  });
});

describe('enrichRecipe with a pantry list', () => {
  it('marks the shopping list by the pantry, also one that is kept', async () => {
    const raw = '# Chana masala\n\n### Ingredience\n\n- citron\n';
    const llm = fakeLlm({ ...MODEL_OUTPUT, nakup: ['citron | 1 ks | spiz', 'pepř černý'] });
    const first = await enrichRecipe(raw, CHANA_PATH, llm, { pantry: ['černý pepř'] });
    expect(parseRecipe(CHANA_PATH, first.raw).recipe.nakup.map((n) => n.raw)).toEqual(['citron | 1 ks', 'pepř černý | spiz']);
    expect(llm.prompts[0]).toContain('"citron | 1 ks"');

    const second = await enrichRecipe(first.raw, CHANA_PATH, llm, { pantry: ['citrony'] });
    expect(parseRecipe(CHANA_PATH, second.raw).recipe.nakup.map((n) => n.raw)).toEqual(['citron | 1 ks | spiz', 'pepř černý']);
  });
});
