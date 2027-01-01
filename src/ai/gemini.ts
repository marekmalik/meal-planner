export const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';
const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models';
const TIMEOUT_MS = 25_000;

const MAX_RETRY_WAIT_MS = 20_000;

/** The free tier allows 5 requests a minute; a 429 says how long to wait. Null = do not retry. */
async function retryDelayMs(res: Response): Promise<number | null> {
  try {
    const body = (await res.clone().json()) as any;
    const info = body?.error?.details?.find((d: any) => typeof d?.retryDelay === 'string');
    const m = /^(\d+(?:\.\d+)?)s$/.exec(info?.retryDelay ?? '');
    if (!m) return null;
    const ms = Math.ceil(Number(m[1]) * 1000) + 500;
    return ms <= MAX_RETRY_WAIT_MS ? ms : null;
  } catch {
    return null;
  }
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** Gemini via the REST API; the key goes in a header so it never lands in URLs or logs. */
export async function geminiJson(opts: {
  apiKey: string;
  model?: string;
  system: string;
  user: string;
  schema: object;
  fetch?: FetchLike;
  timeoutMs?: number;
}): Promise<unknown> {
  const model = opts.model ?? DEFAULT_GEMINI_MODEL;
  const doFetch: FetchLike = opts.fetch ?? ((url, init) => fetch(url, init));
  const send = () =>
    doFetch(`${ENDPOINT}/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': opts.apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: opts.system }] },
        contents: [{ role: 'user', parts: [{ text: opts.user }] }],
        generationConfig: {
          temperature: 0,
          responseMimeType: 'application/json',
          responseSchema: opts.schema,
          // 2.5 models think by default, which took >25 s for one cart; the task needs no reasoning trace.
          ...(model.startsWith('gemini-2.5') ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
        },
      }),
      signal: AbortSignal.timeout(opts.timeoutMs ?? TIMEOUT_MS),
    });
  let res = await send();
  const wait = res.status === 429 ? await retryDelayMs(res) : null;
  if (wait !== null) {
    await new Promise((resolve) => setTimeout(resolve, wait));
    res = await send();
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Gemini ${res.status}: ${body.slice(0, 200)}`);
  }
  const data = (await res.json()) as any;
  const text: unknown = data?.candidates?.[0]?.content?.parts?.find((p: any) => typeof p?.text === 'string')?.text;
  if (typeof text !== 'string') throw new Error('Gemini returned no text');
  return JSON.parse(text);
}
