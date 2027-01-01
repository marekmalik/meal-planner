import { describe, expect, it, vi } from 'vitest';
import { geminiJson } from '../../src/ai/gemini.js';

function reply(body: unknown, status = 200) {
  return vi.fn(async () => new Response(JSON.stringify(body), { status }));
}

const textReply = (text: string) => reply({ candidates: [{ content: { parts: [{ text }] } }] });

const base = { apiKey: 'test-key', system: 'sys', user: 'hello', schema: { type: 'OBJECT' } };

function sentBody(fetch: ReturnType<typeof reply>) {
  const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
  return JSON.parse(init.body as string);
}

describe('geminiJson', () => {
  it('posts the prompt and returns the parsed JSON text', async () => {
    const fetch = textReply('{"a":1}');
    const out = await geminiJson({ ...base, model: 'm', fetch });
    expect(out).toEqual({ a: 1 });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/m:generateContent');
    expect(url).not.toContain('test-key');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('test-key');
    const body = sentBody(fetch);
    expect(body.systemInstruction).toEqual({ parts: [{ text: 'sys' }] });
    expect(body.contents).toEqual([{ role: 'user', parts: [{ text: 'hello' }] }]);
    expect(body.generationConfig).toMatchObject({
      temperature: 0,
      responseMimeType: 'application/json',
      responseSchema: { type: 'OBJECT' },
    });
  });

  it('disables thinking only for gemini-2.5 models', async () => {
    const f25 = textReply('{}');
    await geminiJson({ ...base, fetch: f25 });
    expect(sentBody(f25).generationConfig.thinkingConfig).toEqual({ thinkingBudget: 0 });
    const f3 = textReply('{}');
    await geminiJson({ ...base, model: 'gemini-3.8-flash', fetch: f3 });
    expect(sentBody(f3).generationConfig).not.toHaveProperty('thinkingConfig');
  });

  it('throws on an HTTP error with the status', async () => {
    await expect(geminiJson({ ...base, fetch: reply({ error: 'quota' }, 429) })).rejects.toThrow(/Gemini 429/);
  });

  it('retries once after the delay a 429 asks for, and not when the delay is too long', async () => {
    const quota = (delay: string) =>
      new Response(JSON.stringify({ error: { code: 429, details: [{ retryDelay: delay }] } }), { status: 429 });
    const ok = new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"a":1}' }] } }] }));
    const fetch = vi.fn().mockResolvedValueOnce(quota('0s')).mockResolvedValueOnce(ok);
    await expect(geminiJson({ apiKey: 'k', system: 's', user: 'u', schema: {}, fetch })).resolves.toEqual({ a: 1 });
    expect(fetch).toHaveBeenCalledTimes(2);

    const slow = vi.fn().mockResolvedValue(quota('60s'));
    await expect(geminiJson({ apiKey: 'k', system: 's', user: 'u', schema: {}, fetch: slow })).rejects.toThrow(/Gemini 429/);
    expect(slow).toHaveBeenCalledTimes(1);
  });

  it('throws when the reply has no text', async () => {
    await expect(geminiJson({ ...base, fetch: reply({ candidates: [] }) })).rejects.toThrow('Gemini returned no text');
  });
});
