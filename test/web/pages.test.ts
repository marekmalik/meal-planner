import { describe, expect, it } from 'vitest';
import {
  alreadyUsedPage,
  cartResultPage,
  confirmPage,
  errorPage,
  rerollResultPage,
  securityHeaders,
} from '../../src/web/pages.js';
import type { CartLine, CartResult, NakupItem } from '../../src/types.js';

function line(status: CartLine['status'], raw: string, extra: Partial<CartLine> = {}): CartLine {
  const item: NakupItem = { raw, dotaz: raw.split(' |')[0]!, mnozstvi: null, jednotka: null, bio: true, spiz: false };
  return { item, recipeSlug: 'r', status, product: null, quantity: 0, fromHistory: false, isBio: false, note: '', ...extra };
}

describe('securityHeaders', () => {
  it('sets every required header', () => {
    const h = securityHeaders();
    expect(h.get('Content-Type')).toBe('text/html; charset=utf-8');
    expect(h.get('Cache-Control')).toBe('no-store');
    expect(h.get('Referrer-Policy')).toBe('no-referrer');
    expect(h.get('X-Robots-Tag')).toBe('noindex, nofollow');
    expect(h.get('X-Content-Type-Options')).toBe('nosniff');
    expect(h.get('Content-Security-Policy')).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    );
  });
});

describe('confirmPage', () => {
  it('renders a POST form without scripts for cart', async () => {
    const res = confirmPage({ kind: 'cart', targetLabel: 'čtvrtek', recipeTitles: ['A', 'B'], actionPath: '/api/a/tok' });
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(html).toContain('method="post"');
    expect(html).toContain('action="/api/a/tok"');
    expect(html).not.toContain('<script');
    expect(html).toContain('Přidat suroviny do košíku?');
    expect(html).toContain('Přidám do košíku Rohlík suroviny na čtvrtek: A a B.');
    expect(html).toContain('Přidat do košíku');
  });

  it('joins three titles on the cart page', async () => {
    const html = await confirmPage({
      kind: 'cart',
      targetLabel: 'sobota',
      recipeTitles: ['A', 'B', 'C'],
      actionPath: '/api/a/tok',
    }).text();
    expect(html).toContain('suroviny na sobota: A, B a C.');
  });

  it('renders the reroll variant and escapes titles', async () => {
    const html = await confirmPage({
      kind: 'reroll',
      targetLabel: 'sobotu',
      recipeTitles: ['<script>x</script>'],
      actionPath: '/api/a/tok',
    }).text();
    expect(html).toContain('method="post"');
    expect(html).not.toContain('<script');
    expect(html).toContain('Vybrat jiný recept?');
    expect(html).toContain('Místo „&lt;script&gt;x&lt;/script&gt;“ vyberu na sobotu jiný recept a pošlu nový e-mail.');
  });
});

describe('cartResultPage', () => {
  const result: CartResult = {
    lines: [
      line('added', 'kuřecí prsa | 500 g', {
        quantity: 2,
        fromHistory: true,
        isBio: true,
        product: { productId: 1, productName: 'Kuřecí řízky', brand: null, textualAmount: '500 g', price: null, inStock: true },
      }),
      line('not_found', 'gochujang | 1 ks'),
      line('skipped_pantry', 'sůl | | spiz'),
      line('add_failed', 'kimchi | 240 g', { note: 'timeout' }),
    ],
    added: 1,
    notFound: 1,
    pantry: 1,
    failed: 1,
  };

  it('lists sections with counts', async () => {
    const html = await cartResultPage(result, { cartUrl: 'https://www.rohlik.cz/', againPath: '/api/a/tok' }).text();
    expect(html).toContain('Hotovo, suroviny jsou v košíku');
    expect(html).toContain('Přidáno (1)');
    expect(html).toContain('Kuřecí řízky – 2× 500 g');
    expect(html).toContain('⭐ už jsme kupovali');
    expect(html).toContain('BIO');
    expect(html).toContain('Nenalezeno (1)');
    expect(html).toContain('gochujang | 1 ks');
    expect(html).toContain('Ze spíže (1)');
    expect(html).toContain('Chyba (1)');
    expect(html).toContain('Otevřít košík');
    expect(html).toContain('Přidat znovu');
    expect(html).not.toContain('<script');
  });

  it('shows the failure heading when nothing was added', async () => {
    const html = await cartResultPage({ ...result, added: 0, lines: result.lines.slice(1) }, {
      cartUrl: 'https://www.rohlik.cz/',
      againPath: null,
    }).text();
    expect(html).toContain('Něco se nepovedlo');
    expect(html).not.toContain('Přidat znovu');
  });
});

describe('other pages', () => {
  it('renders already-used, reroll result and error pages', async () => {
    const cart = await alreadyUsedPage({ kind: 'cart', againPath: '/x', cartUrl: 'https://www.rohlik.cz/' }).text();
    expect(cart).toContain('Tyhle suroviny už jsou v košíku.');
    expect(cart).toContain('Přidat znovu');
    const reroll = await alreadyUsedPage({ kind: 'reroll', againPath: null, cartUrl: 'https://www.rohlik.cz/' }).text();
    expect(reroll).toContain('Tenhle recept už byl vyměněn.');
    expect(reroll).toContain('Nový jídelníček najdete v e-mailu.');
    const done = await rerollResultPage({ dayLabel: 'sobotu', oldTitle: 'A', newTitle: 'B', recipeUrl: 'https://x.invalid/' }).text();
    expect(done).toContain('Na sobotu je nově „B“ (místo „A“). Poslal jsem aktualizovaný e-mail.');
    expect(done).toContain('Zobrazit recept');
    const err = errorPage(410, 'Odkaz vypršel');
    expect(err.status).toBe(410);
    expect(await err.text()).toContain('Odkaz vypršel');
  });
});
