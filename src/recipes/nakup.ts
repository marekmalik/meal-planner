import type { NakupItem } from '../types.js';

const AMOUNT_RE = /^(\d+(?:[.,]\d+)?)\s*(g|kg|ml|l|ks)$/i;

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

export function parseNakup(raw: string): NakupItem | { error: string } {
  const parts = raw.split('|').map((p) => p.trim());
  const dotaz = parts[0] ?? '';
  if (dotaz === '') return { error: 'missing query' };

  let mnozstvi: number | null = null;
  let jednotka: NakupItem['jednotka'] = null;
  let bio = true;
  let spiz = false;

  for (const part of parts.slice(1)) {
    const m = AMOUNT_RE.exec(part);
    if (m) {
      if (mnozstvi !== null) return { error: 'more than one amount' };
      const value = Number(m[1]!.replace(',', '.'));
      const unit = m[2]!.toLowerCase();
      if (unit === 'kg') {
        mnozstvi = round3(value * 1000);
        jednotka = 'g';
      } else if (unit === 'l') {
        mnozstvi = round3(value * 1000);
        jednotka = 'ml';
      } else {
        mnozstvi = round3(value);
        jednotka = unit as 'g' | 'ml' | 'ks';
      }
      continue;
    }
    const flag = part.toLowerCase();
    if (flag === 'spiz') spiz = true;
    else if (flag === 'nebio') bio = false;
    else return { error: `unknown part "${part}"` };
  }

  return { raw, dotaz, mnozstvi, jednotka, bio, spiz };
}

export function formatNakup(item: Omit<NakupItem, 'raw'>): string {
  const parts = [item.dotaz];
  if (item.mnozstvi !== null && item.jednotka !== null) parts.push(`${String(item.mnozstvi)} ${item.jednotka}`);
  if (!item.bio) parts.push('nebio');
  if (item.spiz) parts.push('spiz');
  return parts.join(' | ');
}
