# Recipe template

This is the Obsidian template for a new recipe in the `recepty/` folder of the recipe repository. The frontmatter is what the meal planner reads (validated per category by `src/recipes/schema.ts`, checked by `mp lint`); the body follows the style described in [recipe-style.md](recipe-style.md). Leave `nakup_hash` empty: `mp enrich` computes it from the `### Ingredience` section.

## Folders

Each recipe lives in the folder of its category: `recepty/<folder>/<slug>.md`. The folder defines the category, so the frontmatter has no `typ` key. Files directly in `recepty/` or in other folders are reported by lint.

| Category | Folder |
|---|---|
| `hlavni-jidlo` | `recepty/hlavni-jidla/` |
| `polevka` | `recepty/polevky/` |
| `snidane-a-svacina` | `recepty/snidane-a-svaciny/` |
| `salat` | `recepty/salaty/` |
| `napoj` | `recepty/napoje/` |
| `pomazanka` | `recepty/pomazanky/` |
| `dezert` | `recepty/dezerty/` |
| `priloha-a-pecivo` | `recepty/prilohy-a-pecivo/` |

Images go in `recepty/_img/` and are linked from the end of the body as `![](../_img/<slug>.png)`.

## Frontmatter per category

Each category allows only its own keys; any other key is a lint error (`field <key> is not used for <category>`). Required keys are marked `required`, the rest are optional.

### `hlavni-jidlo` (`recepty/hlavni-jidla/`)

```yaml
---
stav: novinka          # required; overeno | novinka | archiv
porce: 4               # required; positive integer
cas_min: 30            # required; total time in minutes
bilkovina: kure        # required; kure | hovezi | veprove | ryba | morske-plody | kruta | kachna | husa | kralik | lusteniny | vejce | tofu | bez-masa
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
bilkovina: kure        # optional; kure | hovezi | veprove | ryba | morske-plody | kruta | kachna | husa | kralik | lusteniny | vejce | tofu | bez-masa
kuchyne:               # optional; free text
zdroj:                 # optional; source URL
stitky: []             # optional; e.g. [rychle, pro-hosty]
nakup:                 # optional; "query | amount | flags"; amount in g, kg, ml, l or ks; flags: spiz (pantry, never added to the cart), nebio (do not prefer BIO)
  - "kuřecí prsa | 500 g"
  - "sůl jemná | spiz"
nakup_hash:            # optional; written by mp enrich
---
```

### `snidane-a-svacina` (`recepty/snidane-a-svaciny/`)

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
bilkovina: kure        # optional; kure | hovezi | veprove | ryba | morske-plody | kruta | kachna | husa | kralik | lusteniny | vejce | tofu | bez-masa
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

### `pomazanka` (`recepty/pomazanky/`)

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

### `dezert` (`recepty/dezerty/`)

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

### `priloha-a-pecivo` (`recepty/prilohy-a-pecivo/`)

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

Připravte si vše předem, aby vaření proběhlo plynule.

- [ ] Nakrájejte **500 g kuřecích prsou** na kostky
- [ ] Odměřte **1 lžičku soli**

### Postup

1. Kuřecí kostky z **500 g kuřecích prsou** osolte **1 lžičkou soli**.
2. Kuře opečte na pánvi dozlatova a podávejte s rýží.
```
