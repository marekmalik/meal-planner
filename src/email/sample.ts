import type { NakupItem, Recipe } from '../types.js';
import type { WeeklyEmailInput } from './template.js';

function item(raw: string, dotaz: string, mnozstvi: number | null, jednotka: NakupItem['jednotka'], spiz = false): NakupItem {
  return { raw, dotaz, mnozstvi, jednotka, bio: true, spiz };
}

export function sampleRecipes(): Recipe[] {
  const kure: Recipe = {
    slug: 'kremove-citronovo-peprove-kure',
    path: 'recepty/kremove-citronovo-peprove-kure.md',
    title: 'Krémové citronovo-pepřové kuře',
    typ: 'hlavni-jidlo',
    stav: 'overeno',
    porce: 4,
    casMin: 20,
    bilkovina: 'kure',
    omacka: 'smetanova',
    priprava: 'panev',
    kuchyne: 'moderní / rodinná',
    zdroj: 'https://simplehomeedit.com/recipe/creamy-lemon-pepper-chicken/',
    stitky: [],
    nakup: [
      item('kuřecí prsa | 500 g', 'kuřecí prsa', 500, 'g'),
      item('smetana ke šlehání | 300 ml', 'smetana ke šlehání', 300, 'ml'),
      item('kuřecí vývar | 125 ml', 'kuřecí vývar', 125, 'ml'),
      item('citron | 1 ks', 'citron', 1, 'ks'),
      item('parmezán | 50 g', 'parmezán', 50, 'g'),
      item('dijonská hořčice | 1 ks', 'dijonská hořčice', 1, 'ks'),
      item('sůl | | spiz', 'sůl', null, null, true),
    ],
    nakupHash: null,
    ingredients: [
      '2 kuřecí prsa bez kosti a kůže (celkem 500 g)',
      '1 lžička čerstvě drceného černého pepře',
      '35 g hladké mouky',
      '1 lžíce nesoleného másla',
      '125 ml kuřecího vývaru',
      '300 ml smetany ke šlehání',
      'šťáva a kůra z 1 citronu',
      '50 g čerstvě nastrouhaného parmezánu',
    ],
    body: '',
    raw: '',
  };

  const hovezi: Recipe = {
    slug: 'korejske-hovezi-misky-s-ryzi',
    path: 'recepty/korejske-hovezi-misky-s-ryzi.md',
    title: 'Korejské hovězí misky s rýží (Korean Beef Rice Bowls)',
    typ: 'hlavni-jidlo',
    stav: 'novinka',
    porce: 4,
    casMin: 30,
    bilkovina: 'hovezi',
    omacka: 'asijska',
    priprava: 'panev',
    kuchyne: 'korejská (inspirovaná)',
    zdroj: 'https://simplehomeedit.com/recipe/korean-beef-rice-bowls/',
    stitky: [],
    nakup: [
      item('mleté hovězí maso | 500 g', 'mleté hovězí maso', 500, 'g'),
      item('gochujang | 1 ks', 'gochujang', 1, 'ks'),
      item('jasmínová rýže | 370 g', 'jasmínová rýže', 370, 'g'),
      item('kimchi | 240 g', 'kimchi', 240, 'g'),
      item('mrkev | 1 ks', 'mrkev', 1, 'ks'),
      item('okurka | 1 ks', 'okurka', 1, 'ks'),
    ],
    nakupHash: null,
    ingredients: [
      '3 lžíce sójové omáčky',
      '2 lžíce hnědého cukru',
      '1 lžíce gochujang',
      '500 g mletého hovězího masa',
      '2 jarní cibulky',
      '370 g uvařené jasmínové rýže',
      '240 g kimchi',
      '1 mrkev nakrájená na tenké proužky',
    ],
    body: '',
    raw: '',
  };

  return [kure, hovezi];
}

export function sampleEmailInput(): WeeklyEmailInput {
  const [kure, hovezi] = sampleRecipes() as [Recipe, Recipe];
  const base = 'https://example.invalid';
  return {
    weekLabel: '26. října – 1. listopadu',
    cartAllUrl: `${base}/a/cart-all`,
    isUpdate: false,
    days: [
      {
        day: 'thu',
        dayLabel: 'Čtvrtek',
        dateLabel: '29. října',
        recipe: kure,
        recipeUrl: `${base}/recepty/${kure.slug}.md`,
        cartUrl: `${base}/a/cart-thu`,
        rerollUrl: `${base}/a/reroll-thu`,
        changed: false,
      },
      {
        day: 'sat',
        dayLabel: 'Sobota',
        dateLabel: '31. října',
        recipe: hovezi,
        recipeUrl: `${base}/recepty/${hovezi.slug}.md`,
        cartUrl: `${base}/a/cart-sat`,
        rerollUrl: `${base}/a/reroll-sat`,
        changed: false,
      },
    ],
    novinkyToConfirm: [{ title: hovezi.title, recipeUrl: `${base}/recepty/${hovezi.slug}.md` }],
  };
}
