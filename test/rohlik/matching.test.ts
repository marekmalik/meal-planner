import { describe, expect, it, vi } from 'vitest';
import type { NakupItem, RohlikProduct } from '../../src/types.js';
import {
  buildCart,
  candidatesFor,
  chooseQuantity,
  ingredientKey,
  mergeItems,
  isCandidate,
  nameMatchesQuery,
  parsePackSize,
  rulesSuggestion,
  scoreProducts,
  summarize,
} from '../../src/rohlik/matching.js';

const item = (over: Partial<NakupItem> = {}): NakupItem => ({
  raw: 'x',
  dotaz: 'máslo',
  mnozstvi: null,
  jednotka: null,
  bio: true,
  spiz: false,
  ...over,
});

const prod = (productId: number, productName: string, over: Partial<RohlikProduct> = {}): RohlikProduct => ({
  productId,
  productName,
  brand: null,
  textualAmount: null,
  price: null,
  inStock: true,
  ...over,
});

describe('parsePackSize', () => {
  it('parses common amounts', () => {
    expect(parsePackSize('250 g')).toEqual({ value: 250, unit: 'g' });
    expect(parsePackSize('1 kg')).toEqual({ value: 1000, unit: 'g' });
    expect(parsePackSize('6 x 1.5 l')).toEqual({ value: 9000, unit: 'ml' });
    expect(parsePackSize('0,5 l')).toEqual({ value: 500, unit: 'ml' });
    expect(parsePackSize('10 ks')).toEqual({ value: 10, unit: 'ks' });
  });
  it('returns null for unknown units and empty input', () => {
    expect(parsePackSize('3 balení')).toBeNull();
    expect(parsePackSize(null)).toBeNull();
  });
});

describe('nameMatchesQuery', () => {
  it('matches by token prefix', () => {
    expect(nameMatchesQuery('Máslo 82 %', 'máslo')).toBe(true);
    expect(nameMatchesQuery('Jogurt bílý', 'máslo')).toBe(false);
    expect(nameMatchesQuery('cokoli', 'ok')).toBe(true);
  });

  it('requires every query word, ignoring diacritics and Czech endings', () => {
    expect(nameMatchesQuery('Miil Čerstvá smetana ke šlehání 33%', 'smetana ke šlehání')).toBe(true);
    expect(nameMatchesQuery('Mlékárna Kunín Šlehačka de luxe 40%', 'smetana ke šlehání')).toBe(false);
    expect(nameMatchesQuery('Maille Originální dijonská hořčice', 'dijonská hořčice')).toBe(true);
    expect(nameMatchesQuery('Alnatura BIO hořčice středně pálivá', 'dijonská hořčice')).toBe(false);
    expect(nameMatchesQuery('Amadori BIO Kuřecí prso', 'kuřecí prsa')).toBe(true);
    expect(nameMatchesQuery('Farma rodiny Němcovy Kuřecí stehna', 'kuřecí prsa')).toBe(false);
    expect(nameMatchesQuery('BIO Citrony, balení', 'citron')).toBe(true);
    expect(nameMatchesQuery('BIO Limetka 1ks', 'citron')).toBe(false);
  });
});

describe('isCandidate', () => {
  it('rejects processed forms unless the query asks for them', () => {
    expect(isCandidate('It´s Natural BIO Česnek sušený', 'česnek')).toBe(false);
    expect(isCandidate('Česneková pasta', 'česnek')).toBe(false);
    expect(isCandidate('Alnatura BIO Citronová šťáva sklo', 'citron')).toBe(false);
    expect(isCandidate("Charlie's Organics BIO Citron plech", 'citron')).toBe(false);
    expect(isCandidate('Mutti Rajčatová pasta', 'rajčatová pasta')).toBe(true);
  });

  it('rejects known look-alike ingredients', () => {
    expect(isCandidate('BIO Batát (sladká brambora), volně', 'brambory')).toBe(false);
    expect(isCandidate('BIO Brambora raná nepraná, balení', 'brambory')).toBe(true);
    expect(isCandidate('Matylda BIO Čerstvý smetanový sýr', 'smetana')).toBe(false);
    expect(isCandidate('Milko BIO Zakysaná smetana 15 %', 'zakysaná smetana')).toBe(true);
  });
});

describe('scoreProducts', () => {
  const ctx = { history: new Set<number>(), preferred: undefined };

  it('history never rescues a product whose name does not match (real cart from 2026-10-26)', () => {
    const results = new Map([
      ['česnek', [prod(10, 'Česneková pasta'), prod(11, 'J.C.Horn Česnek granulovaný')]],
      ['bio česnek', [prod(1, 'BIO Cibule žlutá, balení'), prod(12, 'It´s Natural BIO Česnek sušený')]],
    ]);
    expect(scoreProducts(item({ dotaz: 'česnek' }), results, { history: new Set([1]), preferred: 1 })).toEqual([]);
  });

  it('a history product beats a better-ranked BIO one', () => {
    const results = new Map([
      ['máslo', [prod(2, 'Máslo obyčejné')]],
      ['bio máslo', [prod(1, 'BIO Máslo'), prod(2, 'Máslo obyčejné')]],
    ]);
    const r = scoreProducts(item(), results, { history: new Set([2]), preferred: undefined });
    expect(r[0]!.product.productId).toBe(2);
    expect(r[0]!.reasons).toContain('history');
  });

  it('BIO wins a near tie', () => {
    const results = new Map([
      ['máslo', [prod(1, 'Máslo farmářské'), prod(2, 'BIO Máslo')]],
      ['bio máslo', []],
    ]);
    const r = scoreProducts(item(), results, ctx);
    expect(r[0]!.product.productId).toBe(2);
  });

  it('penalizes junk and out-of-stock products', () => {
    const results = new Map([
      ['máslo', [prod(1, 'Dárková sada máslo'), prod(2, 'Máslo vyprodané', { inStock: false }), prod(3, 'Máslo')]],
    ]);
    const r = scoreProducts(item({ bio: false }), results, ctx);
    expect(r.map((x) => x.product.productId)).toEqual([3, 1, 2]);
    expect(r.find((x) => x.product.productId === 1)!.reasons).toContain('junk');
    expect(r.find((x) => x.product.productId === 2)!.reasons).toContain('stock');
  });

  it('prefers a whole piece of cheese over pre-grated', () => {
    const results = new Map([
      ['parmezán', [prod(1, 'Parmareggio parmezán strouhaný'), prod(2, 'Parmareggio parmezán 12 měsíců')]],
    ]);
    const r = scoreProducts(item({ dotaz: 'parmezán', bio: false }), results, ctx);
    expect(r[0]!.product.productId).toBe(2);
    expect(r[1]!.reasons).toContain('grated');
  });

  it('applies pack fit bonuses', () => {
    const results = new Map([
      [
        'máslo',
        [
          prod(1, 'Máslo', { textualAmount: '250 g' }),
          prod(2, 'Máslo', { textualAmount: '1 kg' }),
          prod(3, 'Máslo', { textualAmount: '100 g' }),
          prod(4, 'Máslo', { textualAmount: '5 kg' }),
          prod(5, 'Máslo', { textualAmount: '2 kg' }),
        ],
      ],
    ]);
    const r = scoreProducts(item({ bio: false, mnozstvi: 200, jednotka: 'g' }), results, ctx);
    const score = (id: number) => r.find((x) => x.product.productId === id)!.score;
    expect(score(1)).toBe(25); // overshoot 1.25
    expect(score(2)).toBe(-4 + 10); // overshoot 5
    expect(score(3)).toBe(-8 - 5); // pack < need
    expect(score(4)).toBe(-12 - 25); // overshoot 25
    expect(score(5)).toBe(-16); // overshoot 10
  });
});

describe('chooseQuantity', () => {
  it('rounds up by pack size', () => {
    expect(chooseQuantity(item({ mnozstvi: 500, jednotka: 'g' }), prod(1, 'x', { textualAmount: '250 g' }))).toEqual({
      quantity: 2,
      note: 'need 500 g, pack 250 g → 2×',
    });
    expect(chooseQuantity(item({ mnozstvi: 700, jednotka: 'g' }), prod(1, 'x', { textualAmount: '250 g' })).quantity).toBe(3);
  });
  it('accepts being up to 20 % short instead of another pack', () => {
    expect(chooseQuantity(item({ mnozstvi: 300, jednotka: 'ml' }), prod(1, 'x', { textualAmount: '250 ml' })).quantity).toBe(1);
    expect(chooseQuantity(item({ mnozstvi: 500, jednotka: 'g' }), prod(1, 'x', { textualAmount: '260 g' })).quantity).toBe(2);
    expect(chooseQuantity(item({ mnozstvi: 1000, jednotka: 'g' }), prod(1, 'x', { textualAmount: '450 g' })).quantity).toBe(2);
    expect(chooseQuantity(item({ mnozstvi: 1000, jednotka: 'g' }), prod(1, 'x', { textualAmount: '400 g' })).quantity).toBe(2);
    expect(chooseQuantity(item({ mnozstvi: 1000, jednotka: 'g' }), prod(1, 'x', { textualAmount: '390 g' })).quantity).toBe(3);
    expect(chooseQuantity(item({ mnozstvi: 100, jednotka: 'g' }), prod(1, 'x', { textualAmount: '50 g' })).quantity).toBe(2);
  });

  it('defaults to 1 without amount or matching unit', () => {
    expect(chooseQuantity(item(), prod(1, 'x', { textualAmount: '250 g' })).quantity).toBe(1);
    expect(chooseQuantity(item({ mnozstvi: 2, jednotka: 'ks' }), prod(1, 'x', { textualAmount: '250 g' })).quantity).toBe(1);
  });
  it('caps at 10', () => {
    expect(chooseQuantity(item({ mnozstvi: 50, jednotka: 'ks' }), prod(1, 'x', { textualAmount: '1 ks' })).quantity).toBe(10);
  });
});

describe('ingredientKey', () => {
  it.each([
    ['citron', 'citrony'], ['banán', 'banány'], ['rajče', 'rajčata'], ['mrkev', 'mrkve'], ['okurka', 'okurek'],
    ['česnek', 'česneku'], ['červená paprika', 'papriky červené'], ['Batát', 'bataty'],
  ])('takes %s and %s as one ingredient', (a, b) => {
    expect(ingredientKey(a)).toBe(ingredientKey(b));
  });

  it.each([
    ['máslo', 'maso'], ['rajče', 'rajčatový protlak'], ['citron', 'citronová šťáva'], ['kuře', 'kuřecí prsa'], ['kari', 'karé'],
    ['rýže', 'ryba'], ['bílek', 'bílý jogurt'], ['mouka', 'moučka'], ['sladká paprika', 'paprika'],
  ])('keeps %s and %s apart', (a, b) => {
    expect(ingredientKey(a)).not.toBe(ingredientKey(b));
  });
});

describe('mergeItems', () => {
  it('merges same query and unit, keeps different units separate', () => {
    const out = mergeItems([
      { item: item({ dotaz: 'Máslo', mnozstvi: 100, jednotka: 'g', bio: true }), recipeSlug: 'a' },
      { item: item({ dotaz: 'máslo', mnozstvi: 2, jednotka: 'ks' }), recipeSlug: 'b' },
      { item: item({ dotaz: 'máslo', mnozstvi: 150, jednotka: 'g', bio: false, spiz: true }), recipeSlug: 'c' },
    ]);
    expect(out).toHaveLength(2);
    expect(out[0]!.item.mnozstvi).toBe(250);
    expect(out[0]!.recipeSlug).toBe('a+c');
    expect(out[0]!.item.bio).toBe(false);
    expect(out[0]!.item.spiz).toBe(true);
    expect(out[1]!.item.jednotka).toBe('ks');
  });

  it('merges the same words in another order and keeps the first name', () => {
    const out = mergeItems([
      { item: item({ dotaz: 'hovězí mleté maso', mnozstvi: 500, jednotka: 'g' }), recipeSlug: 'a' },
      { item: item({ dotaz: 'Mleté hovězí maso', mnozstvi: 250, jednotka: 'g' }), recipeSlug: 'b' },
      { item: item({ dotaz: 'mleté hovězí maso', mnozstvi: 1, jednotka: 'ks' }), recipeSlug: 'c' },
    ]);
    expect(out.map((e) => [e.item.dotaz, e.item.mnozstvi, e.item.jednotka, e.recipeSlug])).toEqual([
      ['hovězí mleté maso', 750, 'g', 'a+b'],
      ['mleté hovězí maso', 1, 'ks', 'c'],
    ]);
  });

  it('adds an ingredient without an amount to the same one, whichever comes first', () => {
    const plain = { item: item({ dotaz: 'rajčatový protlak' }), recipeSlug: 'a' };
    const amount = { item: item({ dotaz: 'rajčatový protlak', mnozstvi: 1, jednotka: 'ks' }), recipeSlug: 'b' };
    const grams = { item: item({ dotaz: 'rajčatový protlak', mnozstvi: 70, jednotka: 'g' }), recipeSlug: 'c' };
    const view = (entries: Parameters<typeof mergeItems>[0]) =>
      mergeItems(entries).map((e) => [e.item.mnozstvi, e.item.jednotka, e.recipeSlug]);
    expect(view([plain, { ...plain, recipeSlug: 'b' }])).toEqual([[null, null, 'a+b']]);
    expect(view([plain, amount, amount])).toEqual([[2, 'ks', 'a+b+b']]);
    expect(view([amount, plain])).toEqual([[1, 'ks', 'b+a']]);
    expect(view([plain, amount, grams])).toEqual([[1, 'ks', 'a+b'], [70, 'g', 'c']]);
    expect(plain.item.jednotka).toBeNull();
  });

  it('still buys what one recipe needs when another one has it in the pantry', () => {
    const pantry = { item: item({ dotaz: 'rýže', spiz: true }), recipeSlug: 'a' };
    const bought = { item: item({ dotaz: 'rýže', mnozstvi: 300, jednotka: 'g' }), recipeSlug: 'b' };
    const plain = { item: item({ dotaz: 'rýže' }), recipeSlug: 'c' };
    for (const entries of [[pantry, bought, plain], [plain, bought, pantry], [bought, pantry, plain]]) {
      const toBuy = mergeItems(entries).filter((e) => !e.item.spiz);
      expect(toBuy.map((e) => [e.item.mnozstvi, e.item.jednotka])).toEqual([[300, 'g']]);
    }
  });

  it('keeps names that differ in a word separate', () => {
    const out = mergeItems([
      { item: item({ dotaz: 'sladká paprika', mnozstvi: 1, jednotka: 'ks' }), recipeSlug: 'a' },
      { item: item({ dotaz: 'červená paprika', mnozstvi: 1, jednotka: 'ks' }), recipeSlug: 'b' },
      { item: item({ dotaz: 'paprika', mnozstvi: 1, jednotka: 'ks' }), recipeSlug: 'c' },
    ]);
    expect(out).toHaveLength(3);
  });
});

describe('buildCart', () => {
  it('skips pantry, reports not found and search failures, searches once', async () => {
    const search = vi.fn(async (queries: string[]) => {
      const m = new Map<string, RohlikProduct[]>();
      for (const q of queries) {
        if (q.includes('máslo')) m.set(q, [prod(1, 'Máslo', { textualAmount: '250 g' })]);
        if (q.includes('šafrán')) m.set(q, []);
      }
      return m;
    });
    const lines = await buildCart(
      [
        { item: item({ dotaz: 'sůl', spiz: true }), recipeSlug: 'a' },
        { item: item({ dotaz: 'máslo', mnozstvi: 500, jednotka: 'g' }), recipeSlug: 'a' },
        { item: item({ dotaz: 'šafrán' }), recipeSlug: 'b' },
        { item: item({ dotaz: 'kapary', bio: false }), recipeSlug: 'b' },
      ],
      { search, history: new Set([1]), prefs: new Map() },
    );
    expect(search).toHaveBeenCalledTimes(1);
    expect(search.mock.calls[0]![0]).toEqual(['máslo', 'bio máslo', 'šafrán', 'bio šafrán', 'kapary']);
    expect(lines.map((l) => l.status)).toEqual(['skipped_pantry', 'added', 'not_found', 'search_failed']);
    expect(lines[1]!.quantity).toBe(2);
    expect(lines[1]!.fromHistory).toBe(true);
    expect(summarize(lines)).toEqual({ added: 1, notFound: 1, pantry: 1, failed: 1 });
  });
});

describe('candidatesFor', () => {
  it('returns the search pool in rank order with flags', () => {
    const it0 = item({ dotaz: 'máslo', bio: true });
    const results = new Map<string, RohlikProduct[]>([
      ['máslo', [prod(1, 'Máslo 82 %', { textualAmount: '250 g', price: { amount: 59.9, currency: 'CZK' } }), prod(2, 'Máslo tradiční')]],
      ['bio máslo', [prod(3, 'BIO Máslo', { inStock: false }), prod(1, 'Máslo 82 %')]],
    ]);
    const c = candidatesFor(it0, results, { history: new Set([2]), preferred: 3 });
    expect(c.map((x) => x.productId)).toEqual([1, 3, 2]);
    expect(c[0]).toEqual({
      productId: 1,
      productName: 'Máslo 82 %',
      textualAmount: '250 g',
      priceCzk: 59.9,
      inStock: true,
      boughtBefore: false,
      chosenLastTime: false,
      isBio: false,
    });
    expect(c[1]).toMatchObject({ inStock: false, chosenLastTime: true, isBio: true, boughtBefore: false, priceCzk: null });
    expect(c[2]).toMatchObject({ boughtBefore: true, chosenLastTime: false, isBio: false });
  });
});

describe('rulesSuggestion', () => {
  it("matches buildCart's rule pick", async () => {
    const it0 = item({ dotaz: 'smetana ke šlehání', mnozstvi: 500, jednotka: 'ml', bio: false });
    const results = new Map<string, RohlikProduct[]>([
      [
        'smetana ke šlehání',
        [
          prod(10, 'Jogurt bílý'),
          prod(11, 'Smetana ke šlehání 31 %', { textualAmount: '200 ml' }),
          prod(12, 'Smetana ke šlehání 33 %', { textualAmount: '250 ml' }),
        ],
      ],
    ]);
    const history = new Set([12]);
    const lines = await buildCart([{ item: it0, recipeSlug: 'r' }], {
      search: async () => results,
      history,
      prefs: new Map(),
    });
    const s = rulesSuggestion(it0, results, { history, preferred: undefined });
    expect(s).toEqual({ productId: lines[0]!.product!.productId, quantity: lines[0]!.quantity });
    expect(s).toEqual({ productId: 12, quantity: 2 });
  });

  it('is null when nothing matches', () => {
    const results = new Map<string, RohlikProduct[]>([['máslo', [prod(1, 'Jogurt bílý')]]]);
    expect(rulesSuggestion(item({ bio: false }), results, { history: new Set(), preferred: undefined })).toBeNull();
  });
});
