import type { CartLine, NakupItem, PickCandidate, PickDecision, PickRequest, ProductPicker, RohlikProduct } from '../types.js';

type PackUnit = 'g' | 'ml' | 'ks';

const UNITS: Record<string, { factor: number; unit: PackUnit }> = {
  g: { factor: 1, unit: 'g' },
  gr: { factor: 1, unit: 'g' },
  gram: { factor: 1, unit: 'g' },
  gramů: { factor: 1, unit: 'g' },
  kg: { factor: 1000, unit: 'g' },
  mg: { factor: 0.001, unit: 'g' },
  ml: { factor: 1, unit: 'ml' },
  cl: { factor: 10, unit: 'ml' },
  dl: { factor: 100, unit: 'ml' },
  l: { factor: 1000, unit: 'ml' },
  ks: { factor: 1, unit: 'ks' },
  kus: { factor: 1, unit: 'ks' },
  kusů: { factor: 1, unit: 'ks' },
};

const num = (s: string): number => Number(s.replace(',', '.'));

export function parsePackSize(textualAmount: string | null): { value: number; unit: PackUnit } | null {
  if (!textualAmount) return null;
  const text = textualAmount.toLowerCase().replace(/\s+/g, ' ').trim();
  let value: number;
  let unitWord: string;
  const multi = /(\d+(?:[.,]\d+)?)\s*[x×]\s*(\d+(?:[.,]\d+)?)\s*([a-zžřčšěáíéóúůýň]+)/.exec(text);
  if (multi) {
    value = num(multi[1]!) * num(multi[2]!);
    unitWord = multi[3]!;
  } else {
    const single = /(\d+(?:[.,]\d+)?)\s*([a-zžřčšěáíéóúůýň]+)/.exec(text);
    if (!single) return null;
    value = num(single[1]!);
    unitWord = single[2]!;
  }
  const u = UNITS[unitWord];
  if (!u) return null;
  return { value: value * u.factor, unit: u.unit };
}

export const JUNK_PATTERNS: RegExp[] = [
  /\b(d[áa]rkov|d[áa]rek|kolekce|sada|sampler|krabi[čc]k|zkumavk|degusta[čc])/i,
  /\b(snack|tyčink|krekr|lup[íi]nk|chips|vroubk|smažen|sušenk|piškot)/i,
  /\b(m[üu]sli|m[üu]esli|cere[áa]ln|granola)/i,
  /\bsm[ěe]s ovoce\b/i,
];

const STOPWORDS = new Set(['extra', 'panensky', 'panenske', 'mlety', 'mlete', 'jemna', 'jemny', 'strouhany', 'cerstvy', 'cerstva']);

const fold = (s: string): string =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase();

const words = (s: string): string[] => fold(s).split(/[^a-z0-9]+/).filter(Boolean);

/** A word without its Czech ending: "citron" and "citrony", "mrkev" and "mrkve", "rajče" and "rajčata". */
function baseForm(word: string): string {
  const cut = word.replace(/(eho|ych|[aeouy]+)$/, '');
  return (cut.length < 3 ? word : cut)
    .replace(/cat$/, 'c')
    .replace(/([^aeiouy])e([kv])$/, '$1$2');
}

/** Same for names made of the same words in any order and form: "hovězí mleté maso" and "mleté hovězí maso" are one ingredient. */
export function ingredientKey(query: string): string {
  return words(query).map(baseForm).sort().join(' ');
}

function stem(token: string): string {
  return token.slice(0, Math.max(3, token.length - 2));
}

/** Every significant query word must start a word in the product name (diacritics-insensitive, crude Czech stemming). */
export function nameMatchesQuery(name: string, query: string): boolean {
  const tokens = words(query).filter((t) => t.length >= 4 && !STOPWORDS.has(t));
  if (tokens.length === 0) return true;
  const nameWords = words(name);
  return tokens.every((t) => {
    const st = stem(t);
    return nameWords.some((w) => w.startsWith(st));
  });
}

// Processed forms of an ingredient; excluded unless the query itself asks for that form.
const PROCESSED = ['susen', 'granulovan', 'pasta', 'pomazank', 'stav', 'kapsick', 'prasek', 'instantni', 'nalev', 'sirup', 'plech', 'limonad', 'napoj'];

// Products that pass the name match but are a different ingredient.
const CONFUSABLE: { query: RegExp; reject: RegExp }[] = [
  { query: /\bbrambor/, reject: /\b(batat|sladk\w* brambor)/ },
  { query: /\bsmetan/, reject: /\b(syr|jogurt|pomazank|zakysan)/ },
];

/** True when the product is the ingredient the query asks for, not just something Rohlík ranked near it. */
export function isCandidate(name: string, query: string): boolean {
  if (!nameMatchesQuery(name, query)) return false;
  const q = fold(query);
  const n = fold(name);
  const qWords = words(query);
  const nWords = words(name);
  for (const form of PROCESSED) {
    if (nWords.some((w) => w.startsWith(form)) && !qWords.some((w) => w.startsWith(form))) return false;
  }
  for (const c of CONFUSABLE) {
    if (c.query.test(q) && c.reject.test(n) && !c.reject.test(q)) return false;
  }
  return true;
}

export function isBio(name: string): boolean {
  return /\bBIO\b/i.test(name);
}

export function searchQueries(item: NakupItem): string[] {
  return item.bio ? [item.dotaz, `bio ${item.dotaz}`] : [item.dotaz];
}

/** All products the item's queries returned, deduplicated, each with its best search rank. */
export function searchPool(
  item: NakupItem,
  results: Map<string, RohlikProduct[]>,
): Map<number, { product: RohlikProduct; idx: number }> {
  const merged = new Map<number, { product: RohlikProduct; idx: number }>();
  for (const q of searchQueries(item)) {
    const list = results.get(q);
    if (!list) continue;
    list.forEach((product, idx) => {
      const existing = merged.get(product.productId);
      if (!existing || idx < existing.idx) merged.set(product.productId, { product, idx });
    });
  }
  return merged;
}

export function scoreProducts(
  item: NakupItem,
  results: Map<string, RohlikProduct[]>,
  ctx: { history: Set<number>; preferred: number | undefined },
): { product: RohlikProduct; score: number; reasons: string[] }[] {
  const merged = searchPool(item, results);

  const need = item.mnozstvi && item.jednotka ? { value: item.mnozstvi, unit: item.jednotka } : null;

  // Rohlík search boosts past purchases even when unrelated (onion for "garlic"), so a name
  // mismatch must exclude a product outright; a penalty would lose to the history bonus.
  const candidates = [...merged.values()].filter(({ product }) => isCandidate(product.productName, item.dotaz));

  const scored = candidates.map(({ product, idx }) => {
    const name = product.productName;
    const reasons: string[] = ['rel'];
    let score = -idx * 4;
    if (ctx.history.has(product.productId)) {
      score += 1000;
      reasons.push('history');
    }
    if (ctx.preferred === product.productId) {
      score += 800;
      reasons.push('pref');
    }
    if (item.bio && isBio(name)) {
      score += 25;
      reasons.push('bio');
    }
    // The household grates cheese itself and prefers a whole piece.
    if (/strouhan/i.test(fold(name))) {
      score -= 15;
      reasons.push('grated');
    }
    if (JUNK_PATTERNS.some((p) => p.test(name))) {
      score -= 300;
      reasons.push('junk');
    }
    if (!product.inStock) {
      score -= 500;
      reasons.push('stock');
    }
    if (need) {
      const pack = parsePackSize(product.textualAmount);
      if (pack && pack.unit === need.unit && pack.value > 0) {
        if (pack.value >= need.value) {
          const overshoot = pack.value / need.value;
          if (overshoot <= 2) score += 25;
          else if (overshoot <= 5) score += 10;
          else if (overshoot <= 15) score += 0;
          else score -= 25;
        } else {
          score -= 5;
        }
      }
    }
    return { product, score, reasons };
  });

  return scored.sort((a, b) => b.score - a.score || a.product.productId - b.product.productId);
}

// The household accepts being up to 20 % short (250 ml cream for 300 ml) rather than buying another pack.
export const SHORTFALL_TOLERANCE = 0.2;

export function packsFor(need: number, pack: number): number {
  const full = Math.max(1, Math.ceil(need / pack));
  return full > 1 && (full - 1) * pack >= need * (1 - SHORTFALL_TOLERANCE) ? full - 1 : full;
}

const fmt = (n: number): string => String(Math.round(n * 1000) / 1000);

export function chooseQuantity(item: NakupItem, product: RohlikProduct): { quantity: number; note: string } {
  if (!item.mnozstvi || !item.jednotka) return { quantity: 1, note: '' };
  const pack = parsePackSize(product.textualAmount);
  if (!pack || pack.unit !== item.jednotka || pack.value <= 0) return { quantity: 1, note: '' };
  const quantity = Math.min(10, packsFor(item.mnozstvi, pack.value));
  return {
    quantity,
    note: `need ${fmt(item.mnozstvi)} ${item.jednotka}, pack ${fmt(pack.value)} ${pack.unit} → ${quantity}×`,
  };
}

/** The item's search pool as picker candidates, in search-rank order. */
export function candidatesFor(
  item: NakupItem,
  results: Map<string, RohlikProduct[]>,
  ctx: { history: Set<number>; preferred: number | undefined },
): PickCandidate[] {
  return [...searchPool(item, results).values()]
    .sort((a, b) => a.idx - b.idx)
    .map(({ product: p }) => ({
      productId: p.productId,
      productName: p.productName,
      textualAmount: p.textualAmount,
      priceCzk: p.price?.amount ?? null,
      inStock: p.inStock,
      boughtBefore: ctx.history.has(p.productId),
      chosenLastTime: ctx.preferred === p.productId,
      isBio: isBio(p.productName),
    }));
}

/** What the rule-based matching would add: top of scoreProducts with chooseQuantity, or null. */
export function rulesSuggestion(
  item: NakupItem,
  results: Map<string, RohlikProduct[]>,
  ctx: { history: Set<number>; preferred: number | undefined },
): { productId: number; quantity: number } | null {
  const top = scoreProducts(item, results, ctx)[0];
  if (!top) return null;
  return { productId: top.product.productId, quantity: chooseQuantity(item, top.product).quantity };
}

type Entry = { item: NakupItem; recipeSlug: string };

/**
 * One entry per ingredient and unit, with the amounts added up. An ingredient without an amount is covered by any pack,
 * so it joins another entry of the same ingredient. A pantry staple never does, or the other recipe's need would not be bought.
 */
export function mergeItems(entries: Entry[]): Entry[] {
  const out: Entry[] = [];
  const byKey = new Map<string, Entry>();
  for (const e of entries) {
    const name = ingredientKey(e.item.dotaz);
    const key = `${name}\u0000${e.item.jednotka}`;
    const sameBought = (o: Entry): boolean => !e.item.spiz && !o.item.spiz && ingredientKey(o.item.dotaz) === name;
    if (e.item.jednotka === null) {
      const other = out.find(sameBought);
      if (other) join(other, e);
      else out.push({ item: { ...e.item }, recipeSlug: e.recipeSlug });
      continue;
    }
    const existing = byKey.get(key) ?? out.find((o) => o.item.jednotka === null && sameBought(o));
    if (!existing) {
      const copy = { item: { ...e.item }, recipeSlug: e.recipeSlug };
      byKey.set(key, copy);
      out.push(copy);
      continue;
    }
    const a = existing.item.mnozstvi;
    const b = e.item.mnozstvi;
    existing.item.mnozstvi = a === null && b === null ? null : (a ?? 0) + (b ?? 0);
    existing.item.jednotka = e.item.jednotka;
    byKey.set(key, existing);
    join(existing, e);
  }
  return out;
}

function join(into: Entry, e: Entry): void {
  into.item.bio = into.item.bio && e.item.bio;
  into.item.spiz = into.item.spiz || e.item.spiz;
  into.recipeSlug = `${into.recipeSlug}+${e.recipeSlug}`;
}

function emptyLine(e: Entry, status: CartLine['status']): CartLine {
  return { item: e.item, recipeSlug: e.recipeSlug, status, product: null, quantity: 0, fromHistory: false, isBio: false, note: '' };
}

export async function buildCart(
  entries: Entry[],
  deps: {
    search: (queries: string[]) => Promise<Map<string, RohlikProduct[]>>;
    history: Set<number>;
    prefs: Map<string, number>;
    picker?: ProductPicker;
  },
): Promise<CartLine[]> {
  const merged = mergeItems(entries);
  const toSearch = merged.filter((e) => !e.item.spiz);
  const queries = [...new Set(toSearch.flatMap((e) => searchQueries(e.item)))];
  const results = queries.length > 0 ? await deps.search(queries) : new Map<string, RohlikProduct[]>();
  const searched = (e: Entry) => !e.item.spiz && searchQueries(e.item).some((q) => results.has(q));
  const decisions = deps.picker ? await aiDecisions(merged, searched, results, deps) : new Map<string, PickDecision>();

  return merged.map((e, i): CartLine => {
    if (e.item.spiz) return emptyLine(e, 'skipped_pantry');
    if (!searched(e)) return emptyLine(e, 'search_failed');

    const ai = decisions.get(String(i));
    if (ai) {
      if (ai.productId === null) return { ...emptyLine(e, 'not_found'), note: `ai: ${ai.reason}` };
      const product = searchPool(e.item, results).get(ai.productId)!.product;
      return {
        item: e.item,
        recipeSlug: e.recipeSlug,
        status: 'added',
        product,
        quantity: ai.quantity,
        fromHistory: deps.history.has(product.productId),
        isBio: isBio(product.productName),
        note: `ai: ${ai.reason}`,
      };
    }

    const ranked = scoreProducts(e.item, results, {
      history: deps.history,
      preferred: deps.prefs.get(e.item.dotaz.toLowerCase()),
    });
    const top = ranked[0];
    if (!top) return emptyLine(e, 'not_found');
    const { quantity, note } = chooseQuantity(e.item, top.product);
    return {
      item: e.item,
      recipeSlug: e.recipeSlug,
      status: 'added',
      product: top.product,
      quantity,
      fromHistory: deps.history.has(top.product.productId),
      isBio: isBio(top.product.productName),
      note: [top.reasons.join(','), note].filter(Boolean).join('; '),
    };
  });
}

/** Asks the picker once for the whole cart; any failure leaves the decision to the rules. */
async function aiDecisions(
  merged: Entry[],
  searched: (e: Entry) => boolean,
  results: Map<string, RohlikProduct[]>,
  deps: { history: Set<number>; prefs: Map<string, number>; picker?: ProductPicker },
): Promise<Map<string, PickDecision>> {
  const requests: PickRequest[] = [];
  merged.forEach((e, i) => {
    if (!searched(e)) return;
    const preferred = deps.prefs.get(e.item.dotaz.toLowerCase());
    const candidates = candidatesFor(e.item, results, { history: deps.history, preferred });
    if (candidates.length === 0) return;
    requests.push({
      key: String(i),
      recipeSlug: e.recipeSlug,
      query: e.item.dotaz,
      amount: e.item.mnozstvi,
      unit: e.item.jednotka,
      preferBio: e.item.bio,
      candidates,
    });
  });
  if (requests.length === 0 || !deps.picker) return new Map();
  try {
    return await deps.picker.pick(requests);
  } catch (err) {
    console.warn('AI picker failed, using rules:', err instanceof Error ? err.message : err);
    return new Map();
  }
}

export function summarize(lines: CartLine[]): { added: number; notFound: number; pantry: number; failed: number } {
  const count = (pred: (l: CartLine) => boolean) => lines.filter(pred).length;
  return {
    added: count((l) => l.status === 'added'),
    notFound: count((l) => l.status === 'not_found'),
    pantry: count((l) => l.status === 'skipped_pantry'),
    failed: count((l) => l.status === 'search_failed' || l.status === 'add_failed'),
  };
}
