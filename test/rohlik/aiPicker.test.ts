import { describe, expect, it, vi } from 'vitest';
import { createGeminiPicker } from '../../src/rohlik/aiPicker.js';
import { buildCart } from '../../src/rohlik/matching.js';
import type { NakupItem, PickRequest, ProductPicker, RohlikProduct } from '../../src/types.js';

const cand = (productId: number, productName: string) => ({
  productId,
  productName,
  textualAmount: null,
  priceCzk: null,
  inStock: true,
  boughtBefore: false,
  chosenLastTime: false,
  isBio: false,
});

const req = (key: string, ids: number[]): PickRequest => ({
  key,
  recipeSlug: 'r',
  query: 'citron',
  amount: 2,
  unit: 'ks',
  preferBio: true,
  candidates: ids.map((id) => cand(id, `P${id}`)),
});

function geminiReply(picks: unknown, status = 200) {
  const body = { candidates: [{ content: { parts: [{ text: JSON.stringify({ picks }) }] } }] };
  return vi.fn(async () => new Response(JSON.stringify(body), { status }));
}

describe('createGeminiPicker', () => {
  it('sends the key in a header and keeps only valid picks', async () => {
    const fetch = geminiReply([
      { key: 'a', productId: 2, quantity: 30, reason: 'lemons' },
      { key: 'b', productId: 99, quantity: 1, reason: 'invented' },
      { key: 'c', productId: null, quantity: 0, reason: 'no fresh garlic' },
      { key: 'zzz', productId: 1, quantity: 1, reason: 'unknown key' },
    ]);
    const picker = createGeminiPicker({ apiKey: 'test-key', model: 'm', fetch });
    const out = await picker.pick([req('a', [1, 2]), req('b', [3]), req('c', [4])]);
    expect(out.get('a')).toEqual({ productId: 2, quantity: 10, reason: 'lemons' });
    expect(out.has('b')).toBe(false);
    expect(out.get('c')).toEqual({ productId: null, quantity: 0, reason: 'no fresh garlic' });
    expect(out.size).toBe(2);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/m:generateContent');
    expect(url).not.toContain('test-key');
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('test-key');
  });

  it('throws on an HTTP error', async () => {
    const picker = createGeminiPicker({ apiKey: 'k', fetch: geminiReply([], 429) });
    await expect(picker.pick([req('a', [1])])).rejects.toThrow(/Gemini 429/);
  });

  it('does not call the API without requests', async () => {
    const fetch = geminiReply([]);
    await createGeminiPicker({ apiKey: 'k', fetch }).pick([]);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('buildCart with a picker', () => {
  const item = (dotaz: string, over: Partial<NakupItem> = {}): NakupItem => ({
    raw: dotaz, dotaz, mnozstvi: null, jednotka: null, bio: false, spiz: false, ...over,
  });
  const p = (productId: number, productName: string): RohlikProduct => ({
    productId, productName, brand: null, textualAmount: null, price: null, inStock: true,
  });
  const results = new Map([
    ['parmezán', [p(1, 'Alnatura BIO Gouda strouhaná'), p(2, 'Miil Grana Padano DOP')]],
    ['česnek', [p(3, 'Česneková pasta')]],
    ['máslo', [p(4, 'Máslo')]],
  ]);
  const entries = [
    { item: item('parmezán'), recipeSlug: 'r' },
    { item: item('česnek'), recipeSlug: 'r' },
    { item: item('máslo'), recipeSlug: 'r' },
    { item: item('sůl', { spiz: true }), recipeSlug: 'r' },
  ];
  const base = { search: async () => results, history: new Set<number>([1]), prefs: new Map<string, number>() };

  it('uses AI decisions and falls back to rules for items the AI left out', async () => {
    const pick = vi.fn(async (reqs: PickRequest[]) => {
      expect(reqs.map((r) => r.query)).toEqual(['parmezán', 'česnek', 'máslo']);
      expect(reqs[0]!.candidates.find((c) => c.productId === 1)!.boughtBefore).toBe(true);
      return new Map([
        ['0', { productId: 2, quantity: 1, reason: 'grana padano is fine' }],
        ['1', { productId: null, quantity: 0, reason: 'only paste' }],
      ]);
    });
    const lines = await buildCart(entries, { ...base, picker: { pick } });
    expect(lines.map((l) => [l.status, l.product?.productId ?? null])).toEqual([
      ['added', 2],
      ['not_found', null],
      ['added', 4],
      ['skipped_pantry', null],
    ]);
    expect(lines[0]!.note).toBe('ai: grana padano is fine');
    expect(lines[2]!.note).not.toMatch(/^ai:/);
  });

  it('falls back to the rules when the picker throws', async () => {
    const picker: ProductPicker = { pick: async () => { throw new Error('quota'); } };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const lines = await buildCart(entries, { ...base, picker });
    warn.mockRestore();
    // rules: gouda does not match "parmezán", grana neither, the paste is a processed form
    expect(lines.map((l) => l.status)).toEqual(['not_found', 'not_found', 'added', 'skipped_pantry']);
  });
});
