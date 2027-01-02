# Project rules

Meal planner is a live app that a household relies on every week, and this repository is public.
`main` is the released version and goes to production at once: Vercel deploys the code and Supabase
applies new migrations. Work collects on `develop` and reaches `main` only through a release. `README.md` says what the app does, how it is set up and what each variable means.

## Commands

- `npm run check` checks the types and runs the tests, as CI does. A change is done when it passes.
- `npm run gen:docs` rebuilds `src/mcp/recipeDocs.generated.ts`. Run it after editing a file in
  `docs/`, and never edit the generated file.
- `npm run mp -- <command>` is the command line tool, written `mp <command>` below. `mp preview`
  renders the email and the web pages from sample data into `.preview/`.
- The tests in `test/db/repo.int.test.ts` are skipped unless `SUPABASE_TEST_URL` and
  `SUPABASE_TEST_SECRET_KEY` are set. After changing `src/db/repo.ts` or a migration, run them
  against a local Supabase. If you could not, say so in the final message, because
  `npm run check` passes without them.

## Live accounts

`.env.local` holds production credentials, and the command line tools load it. These actions reach
real people or real data, so run one only when the user asks for that action:

- `mp send`, or a request to `/api/tick`. Either can email the plan to the household.
- `mp schedule set`, `pause` and `resume`, `mp tokens revoke` and `mp rohlik login`. They change
  the production database.
- Adding to the Rohlík cart, or calling a tool of the deployed MCP server that writes.
- `supabase db push --remote`, or any other write to the production database.

To check behavior, use the tests and the fakes in `test/helpers/fakes.ts`. `mp plan`,
`mp schedule show` and `mp history` only read, but their output is private.

## Public repository

Code, tests, docs, commits and pull requests never contain real names, email addresses, the address
of the deployed app, the name of the recipe repository, household details or secrets. Use
`example.com` and the data already in `test/fixtures/`. Gitleaks runs before each commit and in CI,
but it finds only secrets, so check the rest yourself.

## Code

- `src/core/` holds the planning rules as pure functions. `src/ops/` holds the operations that the
  API, the MCP tools and the command line share, so a new behavior belongs there and not in one
  caller.
- Operations get the database, recipes, mailer, Rohlík, clock and random seed through `Deps` in
  `src/ops/types.ts`, and `src/deps.ts` builds the real ones. This is what lets the tests run
  without live accounts. Writing to the recipe repository goes through
  `src/recipes/githubWrite.ts`, which uses the global `fetch`, so a test has to replace `fetch`.
- Dates follow Prague time. Use the helpers in `src/core/week.ts`.
- Emails and web pages are in Czech. Code, comments, tool descriptions, docs and commits are in
  English.

## What has to keep working

- Saved settings and past plans, links in emails that were already sent, MCP tool names, the recipe
  file format and the variables of self-hosted copies. A household that changes nothing gets the
  same plan and the same email as before.
- Code and migration do not go live at the same moment. A migration has to work with the code that
  is already deployed, so add columns with defaults, and remove or rename one only after no
  deployed code uses it. The release refuses a migration that removes what the last version uses, so
  a removal goes out one release after the code that stops using it. Never edit a migration that is
  on `main`. Add a new one.
- An existing test describes behavior someone relies on. Change one only when the task changes that
  behavior, and name it in the final message.

## Git

Start a branch from `develop` and merge it into `develop` through a pull request once the `check` job is
green. Never open a pull request from `develop` to `main`, and never push to `main` except through
`cut-release`. Commits and pull requests carry no AI attribution lines.

The pre-commit hook refuses a commit on `main`. Run `lefthook install` once per clone to get it, together
with the secret scan.

## Releases and changelog

Units, paths, tag prefix, version locations and gates live in
`.claude/ai-development/release-workflow.json`. Read current numbers from there and from
`report-release-status`, because any number written elsewhere goes out of date.

- A change to the app gets a changelog fragment in `.changes/` in the same pull request, without
  being asked (`write-changelog-fragment`). Tests, docs and the other paths under `meta` in that
  file need none.
- Do not release because a change landed. Changes wait on `develop` and go out together when the user
  asks. A release is due after 7 days without a new fragment, when the oldest has waited 30 days, or
  at once for a security fix. The session start and the issue "A release is ready" say so.
- `cut-release` is the only way to change a version number, and `decide-version-bump` holds the bump
  policy. The release moves `main` to `develop`, so it is also the deployment to production.
- Ask the user before two things only: pushing a release tag, because that publishes the release,
  and a fragment that declares a MAJOR break.

These skills come from the `release-workflow` plugin. Without it, write the fragment by hand as
`.changes/README.md` describes and leave the version alone.
