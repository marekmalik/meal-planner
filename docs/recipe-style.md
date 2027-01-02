# Recipe style

How a recipe body in the `recepty/` folder of the recipe repository is written.

Every recipe file also starts with a YAML frontmatter block that the meal planner reads (see `docs/recipe-template.md` and `src/recipes/schema.ts`). The frontmatter is not part of the body rules below: the `---` lines that delimit it are allowed, while horizontal rules inside the body are not. An image line at the very end of the body (`![](../_img/<slug>.png)`) is allowed. The folder a recipe lives in defines its category, so the frontmatter has no `typ`.

## Contents

- [Section 1 — Title](#section-1--title)
- [Section 2 — Source](#section-2--source)
- [Section 3 — Description](#section-3--description)
- [Section 4 — Metadata](#section-4--metadata)
- [Section 5 — Ingredience](#section-5--ingredience)
- [Section 6 — Priprava pred varenim](#section-6--priprava-pred-varenim)
- [Section 7 — Postup](#section-7--postup)
- [Translation guidelines](#translation-guidelines)
- [Formatting rules](#formatting-rules)

## Section 1 — Title

Use a level-one headline (`#`) with the Czech name of the dish.

When the recipe counts on something already prepared, such as baked pumpkin or cooked chickpeas, and its steps do not say how to make it, put an Obsidian callout right below the title, above the source. Say what has to be ready, how to make it or what to buy instead, and whether the total time leaves it out.

- First line: `> [!warning] Připravte předem`
- Example of the next line: `> Recept počítá se **450 g už uvařené cizrny**. Nejjednodušší je použít cizrnu z konzervy.`

## Section 2 — Source

This section is conditional:

- **URL input**: Always include it immediately below the title (or the callout), formatted as a Markdown link with the recipe name and site name as link text
  - Example: `[Recipe Name | Site Name](https://example.com/recipe-url)`
- **Screenshot, photo, PDF, or other file**: If a source is identifiable from the content (book title, magazine name, brand, website name, author), mention it as plain text below the title
- **No identifiable source**: Skip this section entirely

## Section 3 — Description

- Write one to two sentences in Czech summarizing the dish
- Mention the key flavors, texture, and what sides pair well with it

## Section 4 — Metadata

This entire section is optional. Only include fields that are explicitly and reliably stated in the original recipe. If the source does not mention a field, omit it. Do not guess or calculate values.

Use an unordered list with bold labels. Include only available fields in this order:

- **Priprava**: prep time
- **Vareni**: cooking time
- **Celkovy cas**: total time
- **Chod**: course type
- **Kuchyne**: cuisine
- **Porce**: servings
- **Kalorie**: approximate calories per serving with kcal unit
- **Autor**: original recipe author

If none of these fields are available in the source, skip this section completely.

## Section 5 — Ingredience

- Use a level-three headline: `### Ingredience`
- List every ingredient as an unordered list item
- Bold the quantity and ingredient name within each item (e.g., `- **200 g kureciho masa**`)
- Add clarifications in parentheses where a Czech cook might need context
- If the recipe calls for a side dish, add it as the last item in italics with the label "Priloha" (e.g., `- *Priloha: ryze*`)

## Section 6 — Priprava pred varenim

This section is always included, even when the original recipe does not have it. Its purpose is to list everything the cook can do before starting the actual cooking so the process runs smoothly.

- Use a level-three headline: `### Priprava pred varenim`
- Go straight to the checklist, with no sentence before it. Anything worth saying, such as a pan of a certain size, is a checklist item
- Use an unordered checklist where each item starts with `- [ ]`
- Include tasks such as:
  - Washing, peeling, and cutting vegetables or proteins
  - Pre-measuring and combining spices into a single bowl
  - Grating cheese or preparing garnishes
  - Dissolving stock cubes if no fresh stock is available
  - Starting any side dish that takes longer than the main recipe
  - Any other logical prep step inferable from the ingredients and procedure

## Section 7 — Postup

Every ingredient must be mentioned directly in the step where it is used, including its full quantity in bold. The cook must never need to scroll back to the ingredients section. Treat each step as self-contained. This applies to every single ingredient without exception.

- Use a level-three headline: `### Postup`
- Use an ordered list where each step is one clear action or closely related set of actions
- Reference exact ingredient quantities in bold within each step
- Keep steps concise but detailed enough that no guesswork is required
- Include sensory cues (color, sound, smell, texture) where appropriate
- For cooking times (boiling, simmering, baking), always follow times stated in the original recipe
- End with plating and serving instructions including garnish and suggested sides

## Translation guidelines

- Always write the recipe in Czech, whatever the source language (English, Slovak or any other): title, description, ingredients, preparation and steps. Keep the original name only as part of the source link
- Always use metric units: grams, kilograms, milliliters, liters, degrees Celsius, centimeters; spoons (lžíce, lžička) and pieces (ks) are fine for small amounts
- Use standard Czech culinary terminology
- Keep the tone friendly and practical
- Do not transliterate English terms when a common Czech equivalent exists
- For ingredients with no direct Czech equivalent, use the original name and add a brief Czech explanation in parentheses
- Convert Fahrenheit to Celsius
- Convert cups, ounces, and pounds to grams or milliliters, keeping the original measurement in parentheses where it aids clarity

### Czech grammar checklist

The entire output must be grammatically correct Czech:

- Correct declension of nouns, adjectives, and numerals
- Proper verb conjugation and aspect (dokonavy vs. nedokonavy vid)
- Agreement between subject and predicate
- Correct use of prepositions with their required grammatical cases
- Natural Czech word order

## Formatting rules

The recipe output uses these Markdown elements only:

- Headlines for section headers
- Ordered lists for sequential cooking steps
- Unordered lists for ingredients, metadata, and preparation checklist items
- Bold for ingredient quantities and names inside list items
- Italics only for the side-dish line in the ingredient list
- Checkbox markers (`- [ ]`) for the pre-cooking preparation checklist
- A blockquote (`> **Důležité:** …`) for an important warning the cook must not miss, placed right before the step it concerns
- An Obsidian callout (`> [!warning] Připravte předem`) below the title for something that has to be ready beforehand

Do not use emojis, code blocks, tables, or horizontal rules.
