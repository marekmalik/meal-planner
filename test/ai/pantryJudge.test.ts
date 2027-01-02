import { describe, expect, it, vi } from 'vitest';
import { createGeminiPantryJudge } from '../../src/ai/pantryJudge.js';
import type { PantryCandidate } from '../../src/types.js';

function geminiReply(answer: unknown, status = 200) {
  const body = { candidates: [{ content: { parts: [{ text: JSON.stringify(answer) }] } }] };
  return vi.fn(async () => new Response(JSON.stringify(body), { status }));
}

const items: PantryCandidate[] = [
  { key: 'a', ingredient: 'sójová omáčka', product: 'Sójová omáčka 500 ml' },
  { key: 'b', ingredient: 'kuřecí prsa', product: 'Kuřecí prsní řízky 600 g' },
];

describe('createGeminiPantryJudge', () => {
  it('returns the verdicts by key', async () => {
    const fetch = geminiReply({ items: [{ key: 'b', keeps: false }, { key: 'a', keeps: true }] });
    const out = await createGeminiPantryJudge({ apiKey: 'k', fetch }).judge(items);
    expect(out).toEqual(new Map([['a', true], ['b', false]]));
  });

  it('ignores unknown keys and entries without a boolean', async () => {
    const fetch = geminiReply({
      items: [{ key: 'x', keeps: true }, { key: 'b', keeps: 'true' }, { key: 'b' }, { keeps: true }, null, { key: 'a', keeps: true }],
    });
    const out = await createGeminiPantryJudge({ apiKey: 'k', fetch }).judge(items);
    expect(out).toEqual(new Map([['a', true]]));
  });

  it('does not call the API for an empty list', async () => {
    const fetch = geminiReply({ items: [] });
    const out = await createGeminiPantryJudge({ apiKey: 'k', fetch }).judge([]);
    expect(out).toEqual(new Map());
    expect(fetch).not.toHaveBeenCalled();
  });

  it('throws when the answer has no items', async () => {
    const judge = createGeminiPantryJudge({ apiKey: 'k', fetch: geminiReply({}) });
    await expect(judge.judge(items)).rejects.toThrow('Gemini returned no verdicts');
  });

  it('throws on HTTP 500', async () => {
    const judge = createGeminiPantryJudge({ apiKey: 'k', fetch: geminiReply({}, 500) });
    await expect(judge.judge(items)).rejects.toThrow(/Gemini 500/);
  });

  it('sends the key only in the header', async () => {
    const fetch = geminiReply({ items: [] });
    await createGeminiPantryJudge({ apiKey: 'secret-key', fetch }).judge(items);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).not.toContain('secret-key');
    expect(init.body).not.toContain('secret-key');
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('secret-key');
  });

  it('sends the ingredient and the product name', async () => {
    const fetch = geminiReply({ items: [] });
    await createGeminiPantryJudge({ apiKey: 'k', fetch }).judge(items);
    const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    const userText = JSON.parse(init.body as string).contents[0].parts[0].text;
    expect(userText).toContain('sójová omáčka');
    expect(userText).toContain('Sójová omáčka 500 ml');
  });
});
