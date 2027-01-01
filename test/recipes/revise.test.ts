import { describe, expect, it } from 'vitest';
import { serializeRecipe } from '../../src/recipes/enrich.js';
import { ingredientsHash, splitFrontmatter } from '../../src/recipes/parse.js';
import { planRevision, type RepoFile } from '../../src/recipes/revise.js';

const DIR = 'recepty';

function body(extra = ''): string {
  return `# Recept

### Ingredience

- **500 g kuřecích prsou**
- **300 ml smetany**

### Příprava před vařením

- [ ] Nakrájejte maso

### Postup

1. Uvařte.
${extra}`;
}

const MAIN_DATA = {
  stav: 'overeno',
  porce: 4,
  cas_min: 30,
  bilkovina: 'kure',
  omacka: 'smetanova',
  nakup: ['kuřecí prsa | 500 g', 'smetana | 300 ml'],
};

function mainRecipe(extra = '', data: Record<string, unknown> = MAIN_DATA): string {
  const b = body(extra);
  return serializeRecipe({ ...data, nakup_hash: ingredientsHash(b) }, b, 'hlavni-jidlo');
}

const KURE = 'recepty/hlavni-jidla/kure.md';
const files = (...entries: [string, string][]): RepoFile[] => entries.map(([path, sha]) => ({ path, sha }));

describe('planRevision frontmatter', () => {
  it('removes a typ key and a disallowed field on a napoj', () => {
    const raw = `---\ntyp: napoj\nstav: overeno\nporce: 2\nbilkovina: kure\n---\n${body()}`;
    const plan = planRevision({ recipesDir: DIR, recipes: [{ path: 'recepty/napoje/caj.md', raw }], files: [] });
    const r = plan.recipes[0]!;
    expect(r.changes).toContain('removed field typ');
    expect(r.changes).toContain('removed field bilkovina');
    expect(splitFrontmatter(r.newRaw).data).toEqual({ stav: 'overeno', porce: 2 });
    expect(r.changed).toBe(true);
    expect(plan.writes).toEqual([{ path: 'recepty/napoje/caj.md', content: r.newRaw }]);
  });

  it('recomputes a stale nakup_hash', () => {
    const b = body();
    const raw = serializeRecipe({ ...MAIN_DATA, nakup_hash: 'a'.repeat(40) }, b, 'hlavni-jidlo');
    const plan = planRevision({ recipesDir: DIR, recipes: [{ path: KURE, raw }], files: [] });
    const r = plan.recipes[0]!;
    expect(splitFrontmatter(r.newRaw).data!.nakup_hash).toBe(ingredientsHash(b));
    expect(r.changes).toEqual(['changed field nakup_hash']);
    expect(r.remainingIssues).toEqual([]);
  });

  it('normalizes key order and leaves a canonical file unchanged', () => {
    const canonical = mainRecipe();
    const fm = splitFrontmatter(canonical);
    const data = fm.data!;
    const shuffled = `---\nporce: 4\nstav: overeno\ncas_min: 30\nomacka: smetanova\nbilkovina: kure\nnakup:\n  - kuřecí prsa | 500 g\n  - smetana | 300 ml\nnakup_hash: ${String(data.nakup_hash)}\n---\n${fm.body}`;

    const plan = planRevision({
      recipesDir: DIR,
      recipes: [
        { path: KURE, raw: shuffled },
        { path: 'recepty/hlavni-jidla/ok.md', raw: canonical },
      ],
      files: [],
    });
    expect(plan.recipes[0]!.changes).toEqual(['normalized frontmatter']);
    expect(plan.recipes[0]!.newRaw).toBe(canonical);
    expect(plan.recipes[1]!.changed).toBe(false);
    expect(plan.recipes[1]!.changes).toEqual([]);
    expect(plan.writes.map((w) => w.path)).toEqual([KURE]);
  });

  it('applies a frontmatter patch that fixes a missing bilkovina', () => {
    const { bilkovina: _b, ...rest } = MAIN_DATA;
    const raw = mainRecipe('', rest);
    const before = planRevision({ recipesDir: DIR, recipes: [{ path: KURE, raw }], files: [] });
    expect(before.recipes[0]!.remainingIssues.some((i) => i.message.includes('bilkovina'))).toBe(true);

    const plan = planRevision({
      recipesDir: DIR,
      recipes: [{ path: KURE, raw }],
      files: [],
      frontmatter: [{ slug: 'kure', set: { bilkovina: 'kure' } }, { slug: 'unknown', set: { porce: 9 } }],
    });
    const r = plan.recipes[0]!;
    expect(r.remainingIssues).toEqual([]);
    expect(r.changes).toEqual(['added field bilkovina']);
    expect(r.newRaw).toBe(mainRecipe());
  });

  it('applies a frontmatter unset', () => {
    const raw = mainRecipe('', { ...MAIN_DATA, kuchyne: 'ceska' });
    const plan = planRevision({ recipesDir: DIR, recipes: [{ path: KURE, raw }], files: [], frontmatter: [{ slug: 'kure', unset: ['kuchyne'] }] });
    expect(plan.recipes[0]!.changes).toEqual(['removed field kuchyne']);
  });

  it('replaces the file with a markdown patch', () => {
    const raw = mainRecipe();
    const replacement = mainRecipe('2. Podávejte.\n');
    const plan = planRevision({ recipesDir: DIR, recipes: [{ path: KURE, raw }], files: [], markdown: [{ slug: 'kure', markdown: replacement }] });
    const r = plan.recipes[0]!;
    expect(r.newRaw).toBe(replacement);
    expect(r.newRaw).toContain('2. Podávejte.');
    expect(r.changes).toEqual(['applied markdown patch']);
  });

  it('only changes image references when there is no frontmatter', () => {
    const raw = `${body('\n![[Pasted image 1.png]]\n')}`;
    const plan = planRevision({ recipesDir: DIR, recipes: [{ path: KURE, raw }], files: files(['Pasted image 1.png', 's1']) });
    const r = plan.recipes[0]!;
    expect(r.newRaw).toBe(body('\n![](../_img/kure.png)\n'));
    expect(r.remainingIssues.map((i) => i.message)).toContain('missing frontmatter');
  });
});

describe('planRevision images', () => {
  it('moves a root wiki-embedded image into _img under the slug', () => {
    const raw = mainRecipe('\n![[Pasted image 1.png|300]]\n');
    const plan = planRevision({ recipesDir: DIR, recipes: [{ path: KURE, raw }], files: files(['Pasted image 1.png', 's1']) });
    const r = plan.recipes[0]!;
    expect(plan.moves).toEqual([{ from: 'Pasted image 1.png', to: 'recepty/_img/kure.png', sha: 's1' }]);
    expect(plan.deletes).toEqual(['Pasted image 1.png']);
    expect(r.newRaw).toContain('![](../_img/kure.png)');
    expect(r.newRaw).not.toContain('![[');
    expect(r.changes).toEqual(['moved image Pasted image 1.png -> _img/kure.png']);
    expect(r.remainingIssues).toEqual([]);
  });

  it('prefers a wiki match under the recipes dir', () => {
    const raw = mainRecipe('\n![[a.png]]\n');
    const plan = planRevision({
      recipesDir: DIR,
      recipes: [{ path: KURE, raw }],
      files: files(['a.png', 'root'], ['recepty/attachments/deep/a.png', 'deep'], ['recepty/x/a.png', 'near']),
    });
    expect(plan.moves).toEqual([{ from: 'recepty/x/a.png', to: 'recepty/_img/kure.png', sha: 'near' }]);
  });

  it('resolves an encoded relative image and uses sanitized names for two images', () => {
    const raw = mainRecipe('\n![x](img/a%20b.png)\n![y](img/Čaj_Foto.JPG "title")\n');
    const plan = planRevision({
      recipesDir: DIR,
      recipes: [{ path: KURE, raw }],
      files: files(['recepty/hlavni-jidla/img/a b.png', 's1'], ['recepty/hlavni-jidla/img/Čaj_Foto.JPG', 's2']),
    });
    expect(plan.moves).toEqual([
      { from: 'recepty/hlavni-jidla/img/a b.png', to: 'recepty/_img/a-b.png', sha: 's1' },
      { from: 'recepty/hlavni-jidla/img/Čaj_Foto.JPG', to: 'recepty/_img/caj-foto.jpg', sha: 's2' },
    ]);
    const r = plan.recipes[0]!;
    expect(r.newRaw).toContain('![x](../_img/a-b.png)');
    expect(r.newRaw).toContain('![y](../_img/caj-foto.jpg)');
    expect(r.remainingIssues).toEqual([]);
  });

  it('prefixes the slug on a collision with a different blob', () => {
    const raw = mainRecipe('\n![a](../../photo.png)\n![b](../../other.png)\n');
    const plan = planRevision({
      recipesDir: DIR,
      recipes: [{ path: KURE, raw }],
      files: files(['photo.png', 's1'], ['other.png', 's2'], ['recepty/_img/photo.png', 'different']),
    });
    expect(plan.moves.map((m) => m.to)).toEqual(['recepty/_img/kure-photo.png', 'recepty/_img/other.png']);
  });

  it('falls back from the slug name when it is taken by a different blob', () => {
    const raw = mainRecipe('\n![[Pasted image 1.png]]\n');
    const plan = planRevision({
      recipesDir: DIR,
      recipes: [{ path: KURE, raw }],
      files: files(['Pasted image 1.png', 's1'], ['recepty/_img/kure.png', 'other']),
    });
    expect(plan.moves.map((m) => m.to)).toEqual(['recepty/_img/pasted-image-1.png']);
  });

  it('moves an image referenced by two selected recipes once', () => {
    const plan = planRevision({
      recipesDir: DIR,
      recipes: [
        { path: KURE, raw: mainRecipe('\n![[shared.png]]\n') },
        { path: 'recepty/hlavni-jidla/ryba.md', raw: mainRecipe('\n![](../../shared.png)\n') },
      ],
      files: files(['shared.png', 's1']),
    });
    expect(plan.moves).toEqual([{ from: 'shared.png', to: 'recepty/_img/kure.png', sha: 's1' }]);
    expect(plan.recipes[1]!.newRaw).toContain('![](../_img/kure.png)');
    expect(plan.deletes).toEqual(['shared.png']);
  });

  it('keeps the old path when an unselected recipe still references it', () => {
    const plan = planRevision({
      recipesDir: DIR,
      slugs: ['kure'],
      recipes: [
        { path: KURE, raw: mainRecipe('\n![[shared.png]]\n') },
        { path: 'recepty/hlavni-jidla/ryba.md', raw: mainRecipe('\n![](../../shared.png)\n') },
      ],
      files: files(['shared.png', 's1']),
    });
    expect(plan.moves).toHaveLength(1);
    expect(plan.deletes).toEqual([]);
  });

  it('reports an unresolvable image', () => {
    const raw = mainRecipe('\n![[missing.png]]\n![](gone.png)\n');
    const plan = planRevision({ recipesDir: DIR, recipes: [{ path: KURE, raw }], files: [] });
    const r = plan.recipes[0]!;
    expect(r.remainingIssues).toContainEqual({ slug: 'kure', level: 'error', message: 'image not found: missing.png' });
    expect(r.remainingIssues).toContainEqual({ slug: 'kure', level: 'error', message: 'image not found: gone.png' });
    expect(r.changed).toBe(false);
  });

  it('leaves external URLs, notes and correct references alone', () => {
    const raw = mainRecipe('\n![](https://example.com/a.png)\n![[Jiná poznámka]]\n![ok](../_img/kure.png)\n');
    const plan = planRevision({ recipesDir: DIR, recipes: [{ path: KURE, raw }], files: files(['recepty/_img/kure.png', 's1']) });
    const r = plan.recipes[0]!;
    expect(r.changed).toBe(false);
    expect(r.changes).toEqual([]);
    expect(plan.moves).toEqual([]);
    expect(r.remainingIssues).toEqual([]);
  });

  it('rewrites a wiki embed of an image already in _img without moving it', () => {
    const raw = mainRecipe('\n![[kure.png]]\n');
    const plan = planRevision({ recipesDir: DIR, recipes: [{ path: KURE, raw }], files: files(['recepty/_img/kure.png', 's1']) });
    expect(plan.moves).toEqual([]);
    expect(plan.recipes[0]!.newRaw).toContain('![](../_img/kure.png)');
    expect(plan.recipes[0]!.changes).toEqual(['rewrote image reference kure.png']);
  });

  it('detects orphan images outside _img', () => {
    const plan = planRevision({
      recipesDir: DIR,
      recipes: [{ path: KURE, raw: mainRecipe('\n![[used.png]]\n') }],
      files: files(
        ['recepty/hlavni-jidla/used.png', 's1'],
        ['recepty/hlavni-jidla/stray.png', 's2'],
        ['recepty/_img/unused.png', 's3'],
        ['recepty/notes.txt', 's4'],
        ['root.png', 's5'],
      ),
    });
    expect(plan.orphanImages).toEqual(['recepty/hlavni-jidla/stray.png']);
  });

  it('limits the revision to the given slugs', () => {
    const stale = serializeRecipe({ ...MAIN_DATA, nakup_hash: 'a'.repeat(40) }, body(), 'hlavni-jidlo');
    const plan = planRevision({
      recipesDir: DIR,
      slugs: ['ryba'],
      recipes: [
        { path: KURE, raw: stale },
        { path: 'recepty/hlavni-jidla/ryba.md', raw: stale },
      ],
      files: [],
      markdown: [{ slug: 'kure', markdown: 'ignored' }],
    });
    expect(plan.recipes.map((r) => r.slug)).toEqual(['ryba']);
    expect(plan.writes.map((w) => w.path)).toEqual(['recepty/hlavni-jidla/ryba.md']);
  });
});

describe('category patch', () => {
  it('moves a root recipe without frontmatter into its category folder and adds the frontmatter', () => {
    const body = '# Kuře na paprice\n\n### Ingredience\n\n- **500 g kuřecích stehen**\n\n### Příprava před vařením\n\nPřipravte si vše.\n\n- [ ] Nakrájejte maso.\n\n### Postup\n\n1. Opečte maso.\n\n![[Pasted image 7.png]]\n';
    const plan = planRevision({
      recipesDir: 'recepty',
      recipes: [{ path: 'recepty/kure-na-paprice.md', raw: body }],
      files: [{ path: 'recepty/kure-na-paprice.md', sha: 'r1' }, { path: 'Pasted image 7.png', sha: 'i1' }],
      category: [{ slug: 'kure-na-paprice', category: 'hlavni-jidlo' }],
      frontmatter: [{ slug: 'kure-na-paprice', set: { stav: 'overeno', porce: 4, cas_min: 60, bilkovina: 'kure', omacka: 'smetanova', nakup: ['kuřecí stehna | 500 g'] } }],
    });
    const r = plan.recipes[0]!;
    expect(r.fromPath).toBe('recepty/kure-na-paprice.md');
    expect(r.path).toBe('recepty/hlavni-jidla/kure-na-paprice.md');
    expect(r.changes[0]).toBe('moved recipe recepty/kure-na-paprice.md -> recepty/hlavni-jidla/kure-na-paprice.md');
    expect(r.remainingIssues.filter((i) => i.level === 'error')).toEqual([]);
    expect(r.newRaw).toMatch(/^---\nstav: overeno\n/);
    expect(r.newRaw).toContain('![](../_img/kure-na-paprice.png)');
    expect(plan.writes.map((w) => w.path)).toEqual(['recepty/hlavni-jidla/kure-na-paprice.md']);
    expect(plan.deletes).toEqual(expect.arrayContaining(['Pasted image 7.png', 'recepty/kure-na-paprice.md']));
  });
});
