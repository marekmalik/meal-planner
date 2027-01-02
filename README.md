# Meal planner

A small server that plans the meals of a week. You choose how many meals you want, from which categories and on which days. It picks recipes from your own GitHub repository, emails the plan, lets you swap a dish from the email, and puts the ingredients into a [Rohlík](https://www.rohlik.cz) shopping cart. It also runs as an MCP server, so you can talk to it from Claude.

The emails and web pages are in Czech. This is a personal project, shared as it is and without support. It is not affiliated with Rohlík.

## How it works

- Recipes are Markdown files with a short header. The format is described in [docs/recipe-template.md](docs/recipe-template.md) and [docs/recipe-style.md](docs/recipe-style.md).
- A scheduled request to `/api/tick` checks whether the weekly email is due and sends it.
- Buttons in the email are signed links that expire. They add the ingredients to the cart or pick another dish.
- Claude connects to `/api/mcp`. Signing in goes through GitHub and only the accounts you list are let in.
- Claude can also add and correct recipes. It never writes to the `main` branch of the recipe repository. It opens a pull request and the recipe is used once you merge it.
- The app itself writes to `main` in one case. When you tap an ingredient on the pantry page opened from your email, it adds the ingredient to the end of `_spiz.md`. It cannot remove anything there or change another file this way.
- Settings, past plans and encrypted tokens live in Supabase. Nothing personal is stored in this repository.

## Which AI does what

| What happens | Who chooses |
|---|---|
| Weekly plan, or swapping a dish | The rules in the code prepare up to 8 valid options and Google Gemini picks the most varied one |
| Cart button in the email | Google Gemini picks the products and amounts from the Rohlík search results |
| Filling the cart in a chat with Claude | Claude picks the products, Gemini is not used |
| Offering bought ingredients for the pantry list | Google Gemini decides once per ingredient whether most of the pack stays at home and keeps for months. You decide what is added |

- Gemini is optional. Without `GEMINI_API_KEY`, or when Gemini fails, the rules choose alone.
- Gemini receives recipe details, recently cooked dishes and your note for the AI. For the cart it receives the shopping list and the offered products, marked with what you bought before. For the pantry offer it receives the names of ingredients and products you bought.
- Claude connects as a custom connector and runs in your own Claude account. The server never calls Claude and needs no Claude key or subscription token.
- The one exception is the optional local command `mp enrich`, which fills in missing recipe details. It calls the Claude API and needs an `ANTHROPIC_API_KEY` from the Claude Console.

## Run your own

You need Node 22 or newer, a Supabase project, a Vercel project, a Gmail account with an app password, and a GitHub repository for the recipes. The app works in Prague time and the cart works only with rohlik.cz.

### 1. Recipe repository

Create a GitHub repository, private if you like, with a `main` branch and this layout:

```text
recepty/
  snidane/                    breakfasts
  svaciny-a-chutovky/         snacks, spreads and appetizers
  polevky/                    soups
  hlavni-jidla/               main dishes
  prilohy/                    side dishes
  salaty/                     salads
  sladka-jidla-a-dezerty/     sweet dishes and desserts
  peceni/                     sweet and savory baking
  vanoce-a-svatky/            Christmas and Easter dishes
  napoje/                     drinks
  zavarovani-a-dochucovadla/  preserves, sauces and seasonings
  _img/                       pictures
```

The folder decides the category of a recipe. [docs/recipe-template.md](docs/recipe-template.md) says which dish goes where. You can describe a category in an `_index.md` in its folder, and the app does not treat that file as a recipe.

Each recipe is one Markdown file. Copy the header from [docs/recipe-template.md](docs/recipe-template.md), or start from the samples in [test/fixtures/recepty](test/fixtures/recepty). To check your files, run `npm run mp -- lint --path <folder>`.

Start with about ten main dishes with different meats and sauces, most of them marked `stav: overeno`. Recipes marked `novinka` are planned only on the days you allow, by default on the weekend. The dishes of one week have different meats and sauces as long as there are enough recipes. With a small collection dishes repeat sooner than after the usual 14 days. Main dishes need the protein, sauce, time and shopping list in their header. The other categories need only what the template marks as required.

### 2. Access to GitHub

Create the Vercel project first, so that you know the address of the app. It is `<APP_URL>` in the steps below.

- **Token for the recipes.** Create a fine-grained personal access token limited to the recipe repository. Give it the repository permissions **Contents: Read and write** and **Pull requests: Read and write**. With read access only, planning works but adding recipes fails.
- **Sign-in for Claude.** Create a GitHub OAuth app. Its callback address is `<APP_URL>/oauth/github/callback`.

### 3. Database and deployment

1. Install the packages with `npm ci` and run the tests with `npm run check`.
2. Link your Supabase project with `supabase link` and apply the migrations with `supabase db push --remote`. This needs Supabase CLI 3, where the command without `--remote` changes only a local database.
3. Set the variables below in Vercel for Production. `scripts/set-secret.sh NAME` stores one without showing it, both in Vercel and in `.env.local`.
4. Deploy to Vercel.

### 4. Weekly email

The app sends nothing until something calls `/api/tick` regularly. Turn on the `pg_cron` and `pg_net` extensions in Supabase and run this in its SQL editor with your own values:

```sql
select cron.schedule(
  'meal-planner-tick',
  '*/5 * * * *',
  $$
  select net.http_get(
    url := '<APP_URL>/api/tick',
    headers := jsonb_build_object('Authorization', 'Bearer <TICK_SECRET>'),
    timeout_milliseconds := 60000
  );
  $$
);
```

The daily cron in `vercel.json` is only a backup.

### 5. Claude and Rohlík

1. In Claude, add a custom connector with the address `<APP_URL>/api/mcp` and sign in with a GitHub account from `ALLOWED_GITHUB_LOGINS`.
2. Tell Claude who should get the email, for example "Send the weekly plan to you@example.com". The list is empty at first and no plan can be sent without it.
3. Tell Claude on which days you cook, when the plan should come and what you do not eat, for example "We cook on Thursday and Saturday, send the plan on Tuesday and leave out pork".
4. Ask Claude to connect Rohlík and follow the link. After you sign in, the browser shows a page on `localhost` that does not load. That is expected. Copy its whole address and paste it to Claude. The sign-in has to be repeated about every 30 days.
5. Ask for a preview of the plan. It sends nothing.

## Choose what is planned

At first the app plans one main dish for every day with any protein and sends the email at 18:00, three days before the first meal. For a week that starts on Monday that is the Friday before. Change it by telling Claude what you want. Claude proposes the days and saves the change after you agree.

For example:

- "Plan five main dishes and two soups a week."
- "Cook only on Thursday and Saturday."
- "On Saturday plan a soup, a main dish and a salad."
- "Send the plan on Sunday at 17:00 for the next week."
- "Send the plan two days before the first meal."
- "Always send me the plan for the next two meals only."
- "New recipes only on Friday and Saturday."
- "On weekdays nothing longer than 30 minutes."
- "Do not plan pork and eggs."
- "Remember for planning that one of us does not like mushrooms."
- "How is the plan set up now?"

| Setting | At first | What you can choose |
|---|---|---|
| Meals | one main dish every day | up to 4 a day and 28 a week, from breakfasts, snacks, soups, main dishes, side dishes, salads, desserts, baking, holiday dishes, drinks, and preserves and sauces |
| Email | 18:00, three days before the first meal of the week | another number of days from 1 to 7, or a fixed day, at any time. When the day is not before the first meal of the week, the email plans the next week |
| Meals in one email | the whole week | 1 to 28. Each email then comes the chosen number of days before its first meal. Meals of one day stay together and every week starts anew |
| Repeating a dish | after 14 days at the earliest | 0 to 60 days |
| Proteins in main dishes | all, including meatless dishes | leave out any of them |
| New recipes | sometimes, on the weekend | never, sometimes or often, on any days |
| Weekday dishes | up to 45 minutes when there is a choice | another limit or none |
| Note for the AI | empty | a sentence about your household. It is used only when `GEMINI_API_KEY` is set |

When a category has fewer recipes than you plan for a week, Claude warns you and dishes repeat within the week. A category without recipes cannot be planned. Drinks have no shopping list, so they have no cart button.

Without Claude you can change the same settings from the command line, for example `npm run mp -- schedule set --meals "mon polevka+hlavni-jidlo, thu hlavni-jidlo"` or `npm run mp -- schedule set --exclude-proteins "veprove, vejce"`. Run `npm run mp -- schedule set --help` for all options.

## Adding recipes

Give Claude a link, a photo or a text and ask it to add the recipe. It rewrites the recipe in Czech in the required format, checks it and opens a pull request in the recipe repository. Merge it and the recipe can be planned.

Keep what you always have at home in one list, `_spiz.md` in the recipe folder, with one ingredient per list item. A new recipe is marked by it, so those ingredients do not go to the cart. Edit the file, or tell Claude "add honey to the pantry". The app does not rewrite recipes that already exist, but the cart button skips everything that is on the list at that moment. Without the list, each recipe marks its own staples.

A recipe often needs a spoon of something and the rest of the pack stays at home. The weekly email therefore offers such ingredients under "Nově doma", once a delivered Rohlík order contains them. Its button opens a page where you add them to `_spiz.md` one by one or all at once. What you do not add is offered in two emails at most, and again after you buy it next time. The offer needs `_spiz.md` with at least one ingredient, `GEMINI_API_KEY`, and a GitHub token that can write to the recipe repository.

Claude can also change a recipe's status, or review all recipes and propose fixes. These come as pull requests too.

## Variables

| Variable | What it is |
|---|---|
| `APP_URL` | Public address of the app |
| `GITHUB_TOKEN` | Fine-grained token for the recipe repository, see step 2 |
| `RECIPES_REPO`, `RECIPES_DIR` | Recipe repository as `owner/name`, and the folder in it |
| `SUPABASE_URL`, `SUPABASE_SECRET_KEY` | Supabase project and its secret key |
| `SMTP_USER`, `SMTP_APP_PASSWORD` | Gmail address and its app password |
| `ALERT_EMAIL` | Where alerts go when something breaks |
| `LINK_SIGNING_KEY`, `TICK_SECRET`, `CRON_SECRET` | Long random strings, each one different |
| `TOKEN_ENC_KEY` | 32 random bytes in base64, for example from `openssl rand -base64 32` |
| `GITHUB_OAUTH_CLIENT_ID`, `GITHUB_OAUTH_CLIENT_SECRET` | The GitHub OAuth app |
| `ALLOWED_GITHUB_LOGINS` | GitHub user names that may sign in, separated by commas |
| `GEMINI_API_KEY` | Optional, a Google AI Studio key that lets Gemini choose products and meals |
| `GEMINI_MODEL`, `GEMINI_MEAL_MODEL` | Optional, other Gemini models for products and for meals |
| `ANTHROPIC_API_KEY` | Optional, only for the local command `mp enrich` |

`.env.example` lists them all. Real values belong in Vercel and in `.env.local`, which git ignores. Never commit them.

## Development

- `main` is the latest released version, so a clone or a deployment from it never gets unannounced changes. Finished work collects on `develop`. Open pull requests against `develop`.
- `npm run check` checks the types and runs the tests. The tests use no live accounts.
- `npm run mp -- --help` lists the command line tools.
- [CHANGELOG.md](CHANGELOG.md) says what changed in each version. A change that people notice comes with a short note in `.changes`, and a release collects the notes.
- `npm run gen:docs` has to run after a change in `docs/`.
- The database tests run only when a local Supabase is available. See `test/db`.

## License

[MIT](LICENSE)
