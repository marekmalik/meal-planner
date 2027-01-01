# Meal planner

A small server that plans the week's dinners. It picks recipes from a private GitHub repository, emails the plan, lets you swap a dish from the email, and puts the ingredients into a [Rohlík](https://www.rohlik.cz) shopping cart. It also runs as an MCP server, so you can talk to it from Claude.

The emails and web pages are in Czech. This is a personal project, shared as it is and without support. It is not affiliated with Rohlík.

## How it works

- Recipes are Markdown files with a short header. The format is described in [docs/recipe-template.md](docs/recipe-template.md) and [docs/recipe-style.md](docs/recipe-style.md).
- A scheduled request to `/api/tick` checks whether the weekly email is due and sends it.
- Buttons in the email are signed links that expire. They add the ingredients to the cart or pick another dish.
- Claude connects to `/api/mcp`. Signing in goes through GitHub and only the accounts you list are let in.
- Settings, past plans and encrypted tokens live in Supabase. Nothing personal is stored in this repository.

## Run your own

You need Node 22 or newer, a Supabase project, a Vercel project, a Gmail account with an app password, and a GitHub repository with recipes.

1. Install the packages with `npm ci` and run the tests with `npm run check`.
2. Apply the database migrations in `supabase/migrations` with `supabase db push`.
3. Create a GitHub OAuth app. Its callback address is `<APP_URL>/oauth/github/callback`.
4. Set the variables below in Vercel for Production. `scripts/set-secret.sh NAME` stores one without showing it.
5. Deploy, then set who gets the email with `npm run mp -- schedule set --recipients you@example.com`. The list is empty at first.
6. Call `/api/tick` every five minutes, for example with `pg_cron` in Supabase, and send the header `Authorization: Bearer <TICK_SECRET>`. The daily cron in `vercel.json` is only a backup.

### Variables

| Variable | What it is |
|---|---|
| `APP_URL` | Public address of the app |
| `GITHUB_TOKEN` | Fine-grained token with access to the recipe repository only |
| `RECIPES_REPO`, `RECIPES_DIR` | Recipe repository as `owner/name`, and the folder in it |
| `SUPABASE_URL`, `SUPABASE_SECRET_KEY` | Supabase project and its secret key |
| `SMTP_USER`, `SMTP_APP_PASSWORD` | Gmail address and its app password |
| `ALERT_EMAIL` | Where alerts go when something breaks |
| `LINK_SIGNING_KEY`, `TICK_SECRET`, `CRON_SECRET` | Long random strings, each one different |
| `TOKEN_ENC_KEY` | 32 random bytes in base64, for example from `openssl rand -base64 32` |
| `GITHUB_OAUTH_CLIENT_ID`, `GITHUB_OAUTH_CLIENT_SECRET` | The GitHub OAuth app |
| `ALLOWED_GITHUB_LOGINS` | GitHub accounts that may sign in, separated by commas |
| `GEMINI_API_KEY` | Optional, lets AI choose products and meals |

`.env.example` lists them all. Real values belong in Vercel and in `.env.local`, which git ignores. Never commit them.

## Development

- `npm run check` checks the types and runs the tests. The tests use no live accounts.
- `npm run mp -- --help` lists the command line tools.
- `npm run gen:docs` has to run after a change in `docs/`.
- The database tests run only when a local Supabase is available. See `test/db`.

## License

[MIT](LICENSE)
