# Meal planner

A small server that plans the week's dinners. It picks recipes from a private GitHub repository, emails the plan, lets you swap a dish from the email, and puts the ingredients into a [Rohlík](https://www.rohlik.cz) shopping cart. It also runs as an MCP server, so you can talk to it from Claude.

The emails and web pages are in Czech. This is a personal project, shared as it is and without support. It is not affiliated with Rohlík.

## How it works

- Recipes are Markdown files with a short header. The format is described in [docs/recipe-template.md](docs/recipe-template.md) and [docs/recipe-style.md](docs/recipe-style.md).
- A scheduled request to `/api/tick` checks whether the weekly email is due and sends it.
- Buttons in the email are signed links that expire. They add the ingredients to the cart or pick another dish.
- Claude connects to `/api/mcp`. Signing in goes through GitHub and only the accounts you list are let in.
- Claude can also add and correct recipes. It never writes to the `main` branch of the recipe repository. It opens a pull request and the recipe is used once you merge it.
- Settings, past plans and encrypted tokens live in Supabase. Nothing personal is stored in this repository.

## Run your own

You need Node 22 or newer, a Supabase project, a Vercel project, a Gmail account with an app password, and a GitHub repository for the recipes. The app works in Prague time and the cart works only with rohlik.cz.

### 1. Recipe repository

Create a GitHub repository, private if you like, with a `main` branch and this layout:

```text
recepty/
  hlavni-jidla/      main dishes, the only ones that are planned
  polevky/           soups
  snidane-a-svaciny/ breakfasts and snacks
  salaty/            salads
  napoje/            drinks
  _img/              pictures
```

Each recipe is one Markdown file. Copy the header from [docs/recipe-template.md](docs/recipe-template.md), or start from the samples in [test/fixtures/recepty](test/fixtures/recepty). To check your files, run `npm run mp -- lint --path <folder>`.

Start with about ten main dishes with different meats and sauces, most of them marked `stav: overeno`. Recipes marked `novinka` are planned only for the weekend, and the dishes of one week never share the same meat or sauce. With a very small collection dishes repeat sooner than after the usual 14 days, or the plan cannot be made at all.

### 2. Access to GitHub

Create the Vercel project first, so that you know the address of the app. It is `<APP_URL>` in the steps below.

- **Token for the recipes.** Create a fine-grained personal access token limited to the recipe repository. Give it the repository permissions **Contents: Read and write** and **Pull requests: Read and write**. With read access only, planning works but adding recipes fails.
- **Sign-in for Claude.** Create a GitHub OAuth app. Its callback address is `<APP_URL>/oauth/github/callback`.

### 3. Database and deployment

1. Install the packages with `npm ci` and run the tests with `npm run check`.
2. Link your Supabase project with `supabase link` and apply the migrations with `supabase db push`.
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
3. Ask Claude to connect Rohlík and follow the link. After you sign in, the browser shows a page on `localhost` that does not load. That is expected. Copy its whole address and paste it to Claude. The sign-in has to be repeated about every 30 days.
4. Ask for a preview of the plan. It sends nothing.

## Adding recipes

Give Claude a link, a photo or a text and ask it to add the recipe. It rewrites the recipe in Czech in the required format, checks it and opens a pull request in the recipe repository. Merge it and the recipe can be planned.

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
| `GEMINI_API_KEY` | Optional, lets AI choose products and meals |

`.env.example` lists them all. Real values belong in Vercel and in `.env.local`, which git ignores. Never commit them.

## Development

- `npm run check` checks the types and runs the tests. The tests use no live accounts.
- `npm run mp -- --help` lists the command line tools.
- [CHANGELOG.md](CHANGELOG.md) says what changed in each version. A change that people notice comes with a short note in `.changes`, and a release collects the notes.
- `npm run gen:docs` has to run after a change in `docs/`.
- The database tests run only when a local Supabase is available. See `test/db`.

## License

[MIT](LICENSE)
