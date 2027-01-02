# Recipe template

This is the Obsidian template for a new recipe in the `recepty/` folder of the recipe repository. The frontmatter is what the meal planner reads (validated per category by `src/recipes/schema.ts`, checked by `mp lint`); the body follows the style described in [recipe-style.md](recipe-style.md). Leave `nakup_hash` empty: `mp enrich` computes it from the `### Ingredience` section.

## Folders

Each recipe lives in the folder of its category: `recepty/<folder>/<slug>.md`. The folder defines the category, so the frontmatter has no `typ` key. Files directly in `recepty/` or in other folders are reported by lint.

| Category | Folder |
|---|---|
| `snidane` | `recepty/snidane/` |
| `svacina` | `recepty/svaciny-a-chutovky/` |
| `polevka` | `recepty/polevky/` |
| `hlavni-jidlo` | `recepty/hlavni-jidla/` |
| `priloha` | `recepty/prilohy/` |
| `salat` | `recepty/salaty/` |
| `dezert` | `recepty/sladka-jidla-a-dezerty/` |
| `peceni` | `recepty/peceni/` |
| `svatky` | `recepty/vanoce-a-svatky/` |
| `napoj` | `recepty/napoje/` |
| `zavarenina` | `recepty/zavarovani-a-dochucovadla/` |

An older repository can keep breakfasts and snacks together in `recepty/snidane-a-svaciny/`. The app still reads that folder, but new recipes do not go there.

A category folder can hold an `_index.md` that describes what belongs there. The app does not treat it as a recipe.

## Which category

Ask these questions in order. The first yes decides. The cuisine and the diet never do.

1. Is it made almost only for Christmas or Easter, such as Christmas cookies or vánočka? It is `svatky`.
2. Is it a drink, or a syrup for one? It is `napoj`.
3. Is it a preserve or something added to other food, such as jam, pesto, a dressing or a spice mix? It is `zavarenina`. A sauce eaten as a whole meal is `hlavni-jidlo`.
4. Is it bread or a sweet or savory bake from dough or batter that is eaten by the piece and keeps for days? It is `peceni`. Roasted meat is not.
5. Is it usually made in the morning, such as porridge, eggs, waffles or American pancakes? It is `snidane`.
6. Is it a soup or a stock, even a filling one? It is `polevka`.
7. Is it a salad, even a filling one with meat? It is `salat`.
8. Is it usually served next to a main dish, such as rice, mash, fries or naan? It is `priloha`.
9. Is it a spread, a dip or a small bite, even a sweet one? It is `svacina`.
10. Is it a sweet dish or a dessert eaten from a plate or with a spoon, such as thin pancakes, fruit dumplings, a crumble or an unbaked cake? It is `dezert`.
11. Everything else eaten for lunch or dinner is `hlavni-jidlo`.

Images go in `recepty/_img/` and are linked from the end of the body as `![](../_img/<slug>.png)`.

## Frontmatter per category

Each category allows only its own keys; any other key is a lint error (`field <key> is not used for <category>`). Required keys are marked `required`, the rest are optional.

### What the app does with each key

| Key | Use |
|---|---|
| `stav` | The weekly plan picks only `overeno` and `novinka`, never `archiv`. Settings decide how often and on which days a `novinka` is planned. |
| `porce` | Shown in the email. |
| `cas_min` | Shown in the email. On weekdays the plan prefers dishes within the time limit from the settings, 45 minutes by default. |
| `bilkovina` | The plan leaves out main dishes with a protein excluded in the settings. It also keeps the same protein from repeating in a week when there are enough recipes. |
| `omacka` | Keeps the same sauce from repeating in a week when there are enough recipes. |
| `priprava`, `kuchyne`, `stitky` | Given to the AI that picks the most varied week. The fixed rules do not use them. |
| `nakup` | Fills the Rohlík cart. Without it the dish has no cart button in the email. The AI also sees the items that are not `spiz`. |
| `nakup_hash` | Lets `mp lint` notice that the ingredients changed and the shopping list may be out of date. |
| `zdroj` | Information only. |

A main dish without `cas_min`, `bilkovina`, `omacka` or `nakup` is never picked for the plan.

In `nakup`, a whole piece named without a number is one piece, so "citron" in the ingredients is `citron | 1 ks`. Leave the amount out for a spoon, a handful, a slice or "to taste".

### The pantry list

A household can keep a list of what is always at home in `recepty/_spiz.md`, one ingredient per list item under any headings. The list then decides which items of a new recipe get the `spiz` flag, whatever the recipe says. Without the file, or with an empty list, mark common staples such as salt, oil and dried spices as `spiz` yourself. Word order and form do not matter, but a different name is a different ingredient.

`bilkovina` names the main source of protein, in meatless dishes too. A dish built on cheese, such as halloumi, mozzarella or ricotta, is `syr`, and one built on chickpeas, lentils or beans is `lusteniny`. Use `bez-masa` only when a meatless dish has no notable source of protein.

### `hlavni-jidlo` (`recepty/hlavni-jidla/`)

```yaml
---
stav: novinka          # required; overeno | novinka | archiv
porce: 4               # required; positive integer
cas_min: 30            # required; total time in minutes
bilkovina: kure        # required; kure | hovezi | veprove | ryba | morske-plody | kruta | kachna | husa | kralik | lusteniny | vejce | syr | tofu | bez-masa
omacka: smetanova      # required; smetanova | rajcatova | kokosova | vyvarova | asijska | olejova | bez-omacky | jina
priprava: panev        # optional; panev | hrnec | trouba | pomaly-hrnec | wok | bez-vareni
kuchyne:               # optional; free text
zdroj:                 # optional; source URL
stitky: []             # optional; e.g. [rychle, pro-hosty]
nakup:                 # required; "query | amount | flags"; amount in g, kg, ml, l or ks; flags: spiz (pantry, never added to the cart), nebio (do not prefer BIO)
  - "kuřecí prsa | 500 g"
  - "sůl jemná | spiz"
nakup_hash:            # optional; written by mp enrich
---
```

### `polevka` (`recepty/polevky/`)

```yaml
---
stav: novinka          # required; overeno | novinka | archiv
porce: 4               # required; positive integer
cas_min: 30            # optional; total time in minutes
bilkovina: kure        # optional; kure | hovezi | veprove | ryba | morske-plody | kruta | kachna | husa | kralik | lusteniny | vejce | syr | tofu | bez-masa
kuchyne:               # optional; free text
zdroj:                 # optional; source URL
stitky: []             # optional; e.g. [rychle, pro-hosty]
nakup:                 # optional; "query | amount | flags"; amount in g, kg, ml, l or ks; flags: spiz (pantry, never added to the cart), nebio (do not prefer BIO)
  - "kuřecí prsa | 500 g"
  - "sůl jemná | spiz"
nakup_hash:            # optional; written by mp enrich
---
```

### `snidane`, `svacina`, `priloha`, `dezert`, `peceni` and `zavarenina`

These categories share one header.

```yaml
---
stav: novinka          # required; overeno | novinka | archiv
porce: 4               # required; positive integer
cas_min: 30            # optional; total time in minutes
zdroj:                 # optional; source URL
stitky: []             # optional; e.g. [rychle, pro-hosty]
nakup:                 # optional; "query | amount | flags"; amount in g, kg, ml, l or ks; flags: spiz (pantry, never added to the cart), nebio (do not prefer BIO)
  - "kuřecí prsa | 500 g"
  - "sůl jemná | spiz"
nakup_hash:            # optional; written by mp enrich
---
```

### `salat` (`recepty/salaty/`)

```yaml
---
stav: novinka          # required; overeno | novinka | archiv
porce: 4               # required; positive integer
cas_min: 30            # optional; total time in minutes
bilkovina: kure        # optional; kure | hovezi | veprove | ryba | morske-plody | kruta | kachna | husa | kralik | lusteniny | vejce | syr | tofu | bez-masa
kuchyne:               # optional; free text
zdroj:                 # optional; source URL
stitky: []             # optional; e.g. [rychle, pro-hosty]
nakup:                 # optional; "query | amount | flags"; amount in g, kg, ml, l or ks; flags: spiz (pantry, never added to the cart), nebio (do not prefer BIO)
  - "kuřecí prsa | 500 g"
  - "sůl jemná | spiz"
nakup_hash:            # optional; written by mp enrich
---
```

### `svatky` (`recepty/vanoce-a-svatky/`)

```yaml
---
stav: novinka          # required; overeno | novinka | archiv
porce: 4               # required; positive integer
cas_min: 30            # optional; total time in minutes
bilkovina: ryba        # optional; the same values as in hlavni-jidlo
kuchyne:               # optional; free text
zdroj:                 # optional; source URL
stitky: []             # optional; e.g. [rychle, pro-hosty]
nakup:                 # optional; "query | amount | flags"; amount in g, kg, ml, l or ks; flags: spiz (pantry, never added to the cart), nebio (do not prefer BIO)
  - "kuřecí prsa | 500 g"
  - "sůl jemná | spiz"
nakup_hash:            # optional; written by mp enrich
---
```

### `napoj` (`recepty/napoje/`)

```yaml
---
stav: novinka          # required; overeno | novinka | archiv
porce: 4               # required; positive integer
zdroj:                 # optional; source URL
stitky: []             # optional; e.g. [rychle, pro-hosty]
---
```
## Body

```markdown
# Název jídla

[Název receptu | Název webu](https://example.com/recept)

Jedna věta o tom, jak jídlo chutná a s čím ho podávat.

- **Příprava:** 10 minut
- **Vaření:** 20 minut
- **Celkový čas:** 30 minut
- **Porce:** 4

### Ingredience

- **500 g kuřecích prsou**
- **1 lžička jemné soli**

*Příloha: rýže*

### Příprava před vařením

- [ ] Nakrájejte **500 g kuřecích prsou** na kostky
- [ ] Odměřte **1 lžičku soli**

### Postup

1. Kuřecí kostky z **500 g kuřecích prsou** osolte **1 lžičkou soli**.
2. Kuře opečte na pánvi dozlatova a podávejte s rýží.
```
