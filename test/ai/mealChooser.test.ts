import { describe, expect, it, vi } from 'vitest';
import { createGeminiMealChooser } from '../../src/ai/mealChooser.js';
import type { MealChoiceRequest, MealDish } from '../../src/types.js';

function geminiReply(choice: unknown, status = 200) {
  const body = { candidates: [{ content: { parts: [{ text: JSON.stringify(choice) }] } }] };
  return vi.fn(async () => new Response(JSON.stringify(body), { status }));
}

const dish = (title: string, day: MealDish['day'] = 'thu'): MealDish => ({
  day,
  date: '2026-10-29',
  title,
  bilkovina: null,
  omacka: null,
  priprava: null,
  kuchyne: null,
  casMin: 30,
  stitky: [],
  ingredients: ['brambory'],
  novinka: false,
});

const request = (indexes = [0, 1, 2]): MealChoiceRequest => ({
  weekStart: '2026-10-26',
  options: indexes.map((index) => ({ index, dishes: [dish(`Dish ${index}`)] })),
  fixed: [],
  recent: [dish('Old dish', 'sat')],
  previous: null,
});

function sentBody(fetch: ReturnType<typeof geminiReply>) {
  const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
  return JSON.parse(init.body as string);
}

describe('createGeminiMealChooser', () => {
  it('returns a valid choice with a trimmed reason', async () => {
    const fetch = geminiReply({ index: 2, reason: `  ${'x'.repeat(200)}  ` });
    const out = await createGeminiMealChooser({ apiKey: 'k', fetch }).choose(request());
    expect(out.index).toBe(2);
    expect(out.reason).toBe('x'.repeat(160));
  });

  it('returns an empty reason when it is missing', async () => {
    const fetch = geminiReply({ index: 1 });
    const out = await createGeminiMealChooser({ apiKey: 'k', fetch }).choose(request());
    expect(out).toEqual({ index: 1, reason: '' });
  });

  it('throws on an unknown index', async () => {
    const chooser = createGeminiMealChooser({ apiKey: 'k', fetch: geminiReply({ index: 7, reason: 'r' }) });
    await expect(chooser.choose(request())).rejects.toThrow('Gemini chose an unknown option');
    const frac = createGeminiMealChooser({ apiKey: 'k', fetch: geminiReply({ index: 1.5, reason: 'r' }) });
    await expect(frac.choose(request())).rejects.toThrow('Gemini chose an unknown option');
  });

  it('throws on HTTP 429', async () => {
    const chooser = createGeminiMealChooser({ apiKey: 'k', fetch: geminiReply({}, 429) });
    await expect(chooser.choose(request())).rejects.toThrow(/Gemini 429/);
  });

  it('sends the key only in the header', async () => {
    const fetch = geminiReply({ index: 0, reason: 'r' });
    await createGeminiMealChooser({ apiKey: 'secret-key', fetch }).choose(request());
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).not.toContain('secret-key');
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('secret-key');
  });

  it('sets thinkingConfig only for gemini-2.5 models', async () => {
    const f25 = geminiReply({ index: 0, reason: 'r' });
    await createGeminiMealChooser({ apiKey: 'k', model: 'gemini-2.5-flash', fetch: f25 }).choose(request());
    expect(sentBody(f25).generationConfig.thinkingConfig).toEqual({ thinkingBudget: 0 });
    const f3 = geminiReply({ index: 0, reason: 'r' });
    await createGeminiMealChooser({ apiKey: 'k', model: 'gemini-3.8-flash', fetch: f3 }).choose(request());
    expect(sentBody(f3).generationConfig).not.toHaveProperty('thinkingConfig');
  });

  it('sends the serialized request including the options', async () => {
    const fetch = geminiReply({ index: 0, reason: 'r' });
    const req = request();
    await createGeminiMealChooser({ apiKey: 'k', fetch }).choose(req);
    const userText = sentBody(fetch).contents[0].parts[0].text;
    expect(userText).toBe(JSON.stringify(req));
    expect(JSON.parse(userText).options).toEqual(req.options);
  });

  it('does not call the API without options', async () => {
    const fetch = geminiReply({ index: 0, reason: 'r' });
    await expect(createGeminiMealChooser({ apiKey: 'k', fetch }).choose(request([]))).rejects.toThrow('No options');
    expect(fetch).not.toHaveBeenCalled();
  });
});
