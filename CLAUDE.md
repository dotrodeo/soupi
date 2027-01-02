# soupi

Backend API for **Soupson**, a shared household cooking app (recipes, meal plan, pantry,
shopping list) with live sync between household members. The only client is the
**sous-web** PWA (`dotrodeo/sous-web`). The native iOS app (`sous-swift`) is retired,
so don't keep API shapes around just for it.

## Stack

Express 5 + TypeScript, Prisma 6 on Postgres 17, Clerk auth, Zod validation, Pino
logging, Vitest. Recipe import loads pages with Puppeteer (system Chromium in the
image, presenting as regular Chrome because many recipe sites refuse headless
browsers) and reads them with rules; OpenAI is only a fallback, used when
`OPENAI_API_KEY` is set and the user has AI access. Meal ideas call Claude
(`@anthropic-ai/sdk`) when `ANTHROPIC_API_KEY` is set. A Python parser (`python/`) splits each saved ingredient
line into amount, unit and item.

## Layout

- `src/routes/`: thin HTTP layer. Each data route is
  `/household/:householdId/...` behind `requireAuth()` + `withHousehold()`, which
  checks that the Clerk user is a household member.
- `src/services/`: business logic and every Prisma call. Mutations wrap their write
  in `broadcast(householdId, type, from, cb)` (`utils/sse.ts`), which pushes an SSE
  event to the household's open `/events/:householdId` streams. The broadcaster and
  the rate limiters are in-memory, so run a single instance per environment.
- `src/schemas/index.ts`: Zod request schemas. `z.object` **strips unknown keys**,
  so a field the client sends but the schema lacks is silently dropped (no 400).
  When you add a column, add it to the schema too.
- `src/middleware/handle.ts`: wraps handlers, maps errors to responses: a
  `NotFoundError` (`src/middleware/errors.ts`) or Prisma's P2025 becomes 404,
  anything else 500.
- `prisma/schema/*.prisma`: modular schema; migrations in `prisma/schema/migrations/`.
- `src/services/scraper.ts` + `src/services/import/`: recipe import. `parsePage()`
  tries pure parsers in order: schema.org JSON-LD, microdata, the post's
  "Ingredients"/"Directions" headings (`headings.ts` + `lines.ts`; an "Optional:"
  section marks lines optional, links go to `notes` when there are no steps), and
  for TikTok/Instagram the `og:description` caption (`caption.ts`). Only when they
  all find nothing does `scrapeRecipe()` ask the AI. Test parsers with sample HTML
  in `tests/unit/services/import.test.ts`; the orchestration (AI gating, link
  following) is tested with puppeteer and `ai` mocked in `scraper.test.ts`.
- Meals (`services/meal.ts`, sous-web#67): planned meals that aren't recipes, a name
  plus `MealItem`s pointing at pantry items (with `optional`). They sit on plan days
  through `PlanDay.meals`. Made or taken off the plan they're kept (the client offers
  them again); `DELETE` soft-deletes. "Made" for recipes and meals shares
  `applyPantryUsage()` (`services/pantry-usage.ts`).
- AI access: `User.aiEnabled` (default off) gates every AI feature, per user, so
  joining a household doesn't grant it. AI routes add `requireAiAccess()` after
  `withHousehold()`; other code asks `hasAiAccess(userId)`
  (`middleware/require-ai-access.ts`), as recipe import does before its OpenAI
  fallback (`scrapeRecipe(url, { allowAi })`). No route sets the flag, and
  `UpdateUserSchema` must never accept it: an admin turns it on with
  `scripts/set-ai-access.ts <email|id> on|off` (`--list` shows who has it).
- Meal ideas (`services/meal-ideas.ts`, `POST /meal-ideas`): Claude
  (`services/meal-ideas-ai.ts`, model from `MEAL_IDEAS_MODEL`, default
  `claude-haiku-5-5`) proposes named dishes with each ingredient tagged pantry (with
  the item id), staple or missing; `checkIdeas()` keeps only dishes whose required
  ingredients are this household's in-stock items or staples (the basics plus
  "always have" links) and that use at least two pantry items. Fewer than three
  survivors ask once more. Batches are cached in memory for 30 minutes per pantry
  state and steer. "Not for us" saves a `MealIdeaDismissal`. Tests mock
  `meal-ideas-ai`.
- Demo mode (`POST /demo`, `services/demo.ts`, on only when `DEMO_TOKEN_SECRET` is
  set): each call makes a throwaway user and household filled from
  `services/demo-data.ts` and returns a signed demo token (`utils/demo-token.ts`).
  `authenticate()` (`middleware/auth.ts`) accepts it in place of a Clerk JWT, so get
  the user with `currentUserId(req)`, never Clerk's `getAuth()`. Demo user ids start
  `demo_`; `User`/`Household.demoExpiresAt` is set, and an hourly job deletes them
  24 h later with everything in the household. Demos can't join or be joined, never
  get the import's AI fallback, and get `DEMO_AI_LIMIT` metered meal idea requests.
- Leaving (`services/household.ts`): `POST /household/:id/leave` and `DELETE /user` take
  someone out of a household, and the last one out deletes it with everything in it
  (`deleteHouseholdData()`: add a new household table there). Deleting an account also
  deletes its Clerk user, after our own data, so that a failure can be retried. `GET /user`
  gives each household's `_count.members`, for the apps to warn with.
- MCP (`/mcp`, `src/routes/mcp.ts` + `src/mcp/server.ts`, on only when
  `MCP_RESOURCE_URL` is set): an MCP server for AI assistants, MCP SDK v2
  (`@modelcontextprotocol/server`, stateless, a new `McpServer` per request). Auth is
  Clerk OAuth via `@clerk/mcp-tools` (`clerkInstrumentHandler`, `discoverable: false`,
  reporting off), mounted ahead of `authenticate()`, so session JWTs and demo tokens
  never reach it. Tools (`src/mcp/tools/`) wrap their body in `run()` and get the
  household with `resolveHousehold(mcpUserId(ctx), args.householdId)` (`src/mcp/context.ts`),
  which allows only the user's own households; scope every lookup to it, as the HTTP
  routes do. Read tools: whoami (live Clerk profile, household member names; never other members' emails), search_recipes, get_recipe, get_pantry,
  get_shopping_list, get_meal_plan. Write tools call the same services as the routes
  (so SSE still fires): update_pantry_item, add_to_shopping_list,
  check_off_shopping_list, add_to_meal_plan (plan days at noon UTC, like sous-web),
  remove_from_meal_plan, mark_made, import_recipe (rate limited per user in memory,
  since every MCP call comes from the assistant's IPs), create_meal and save_recipe
  (the assistant's own ideas; there is no MCP meal-ideas tool, the assistant is the AI),
  merge_pantry_items and delete_pantry_item (ids only, since duplicates share a name),
  update_recipe and delete_recipe, update_meal and delete_meal (with get_meals; upserts
  replace whole ingredient, step and item lists), set_ingredient_match (with
  get_ingredient_matches; ingredient links by name),
  save_swap_group, delete_swap_group and set_recipe_swap (with get_swap_groups to read them),
  create_tag, rename_tag, delete_tag and update_recipe_tags (with get_tags to read them;
  `services/recipe-tag.ts`, which matches names ignoring case like sous-web's `lib/tags.ts`).
  Left out on purpose: joining a household, category management, timers, push, theme.
  Recipes don't store pantry item ids; meals and ingredient links do, and deleting is
  soft, so a merge (`services/pantry-merge.ts`) repoints both to the kept item, and a
  plain delete refuses while either uses the item unless told otherwise. "What's missing" uses `src/mcp/pantry-match.ts`, a
  port of sous-web's client-side matcher (`lib/ingredientMatch.ts` + `recipeHelper.ts`):
  change both together. Tests: a real MCP client against
  the routes with a fake Clerk client (`tests/unit/routes/mcp.test.ts`).
- Swap groups (`services/swap-group.ts`, `/swap-groups`): ingredients a household uses
  in place of each other, as normalized names in order of preference. When a recipe's
  ingredient isn't in stock, the matcher uses another of its group that is
  (`swap`), and the recipe counts as ready. Names compare exactly, not word by word.
  `Recipe.noSwaps` lists ingredients a recipe turned swaps off for
  (`PUT /recipes/:id/swaps`). New households start with `DEFAULT_SWAP_GROUPS`.
- Ingredients have an `optional` flag. Recipe saves take each ingredient as a plain
  line or `{ sentence, optional }`; a plain line is optional when it says
  "optional" (`toIngredientRow()` in `services/recipe.ts`).
- `utils/`: logger, SSE, join codes, dates, constants.
- `tests/unit/`: Vitest with a mocked Prisma (`tests/mocks/prisma.ts`) and mocked
  broadcast (`tests/mocks/broadcast.ts`).
- `tests/integration/`: the real app against a real Postgres (see its README).
  `household-scoping.test.ts` seeds two households and calls every route as one
  household's member with the other's ids. **A new route that takes a household's
  ids gets a row there**: 403 for the other household in the path, 404 for its ids
  under your own household, and the other household's data must be unchanged.

Conventions: soft deletes via `deletedAt` (filter them out in reads), done by `DELETE`
routes — upsert schemas don't accept `deletedAt`, and Zod would silently drop it. Scope
every lookup by a client-sent id to the household (`pantry: { householdId }` or
equivalent), and throw `NotFoundError` (404) when it isn't found, so another
household's id looks the same as a missing one. ESLint with
`perfectionist` (sorted keys and imports), Prettier with 4-space indent.

## Checks

```bash
npx prisma generate      # after schema changes, before tsc/tests
npm run format:check
npm run lint
npm run build            # tsc
npm run typecheck        # tsc over tests, seed and src
npm test
# integration: a local throwaway Postgres, see tests/integration/README.md
DATABASE_URL=postgresql://postgres:it@127.0.0.1:55432/soupi_test npm run test:integration
```

CI runs the same steps on every PR and on pushes to `main`, with a Postgres service
container for the integration tests.

## Workflow

`main` is protected: every change goes through a pull request, CI (`Lint, Build & Test`) must
pass, and the branch must be up to date with `main`. The rules apply to admins too,
so pushing to `main` directly is rejected.

1. Branch off `origin/main` (in a worktree, not the deploy checkout), commit, push,
   and open a PR. Every prod deploy is a release: if the PR will be deployed, bump
   `version` in `package.json` (semver) in the same PR, with
   `npm version <x.y.z> --no-git-tag-version` so the lockfile matches.
2. When CI passes, merge it with a merge commit and delete the branch. If `main`
   moved in the meantime, run `gh pr update-branch <n> --rebase` and wait for CI
   again.
3. Release: tag the merge commit and publish it:
   `git tag vX.Y.Z <merge-sha> && git push origin vX.Y.Z && gh release create vX.Y.Z --generate-notes`.
4. Deploy is automatic (see [Deploy](#deploy)): the merge deploys dev, and
   publishing the release deploys prod. Check dev before publishing the release.

Every PR from a branch in this repo (not drafts, bots or forks) gets an automatic
Claude code review (`.github/workflows/code-review.yml`, the `code-review` plugin),
posted as inline comments. It runs on GitHub-hosted runners with the org secret
`CLAUDE_CODE_OAUTH_TOKEN`. Treat its findings like any reviewer's: verify, then fix
or answer.

## Schema changes

Create migrations against a throwaway Postgres, never a shared database:
`npx prisma migrate dev --name <name>` with `DATABASE_URL` pointing at a scratch
container. The container entrypoint runs `prisma migrate deploy` on start
(`RUN_MIGRATIONS=true`), so a deploy applies pending migrations automatically.
Prefer additive migrations (new nullable columns): the previous image keeps working
against the new schema, which keeps rollback a simple image swap.

## Deploy

Deploys run on a self-hosted GitHub Actions runner on `compute` (labels
`self-hosted, compute, soupi`), from `.github/workflows/deploy.yml` and
`scripts/ci-deploy.sh`:

- A push to `main` deploys **dev**. Publishing a release deploys **prod** from its
  tag. "Run workflow" (Actions > Deploy) deploys any ref to dev, or a `vX.Y.Z` tag
  to prod (redeploy or roll back).
- The workflow never runs for pull requests, and it must stay that way: the runner
  has Docker on compute. Don't add `pull_request` triggers or use the
  `self-hosted` label in other workflows.
- The `.env.*` files stay on compute in `DEPLOY_ENV_DIR` (default
  `/home/souper/git/soupi`); the script links them into the runner's checkout.
- The script rebuilds only `api`, waits for the healthcheck, and for prod tags
  the image `X.Y.Z` (keeping three) and rolls back to `soupi:prod-previous` if the
  new container isn't healthy.
- Before each prod deploy it `pg_dump`s the prod DB to `~/backups/soupi` on
  compute (`DEPLOY_BACKUP_DIR`), keeping the newest ten.

The stacks themselves, for working by hand on compute:

Docker Compose, one stack per environment: `soupi-dev` and `soupi-prod`, each with
`db` (Postgres), `api` and `tunnel` (cloudflared). Container names are
`soupi_<env>_{db,api,tunnel}`.

- Pass `--env-file .env.dev` or `--env-file .env.prod` on **every** `docker compose`
  command. Without it Compose falls back to `dev` and empty Postgres credentials.
- Rebuild only the API: `docker compose --env-file .env.<env> up -d --build api`.
  Avoid `npm run deploy`, which runs `up -d --build` for the whole stack.
- After the prod build, tag the image with the release version:
  `docker tag soupi:prod soupi:X.Y.Z`. Keep the last three version images and
  `docker rmi` older ones. Don't version-tag dev images.
- Roll back by pointing `prod` at the previous version's image:
  `docker tag soupi:<prev> soupi:prod && docker compose --env-file .env.prod up -d api`.
- `pg_dump` the prod DB before a deploy that includes a migration.
- Verify: `curl 127.0.0.1:<API_PORT>/health` → `{"db":"ok","status":"ok"}`, check
  the logs for the migration lines, and confirm an unauthenticated request to a
  data route returns 401 through the public hostname.
- `.env.*` files hold secrets. Never print or commit them.
