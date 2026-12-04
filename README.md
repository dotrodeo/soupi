# Soupi

Soupi is the backend API for **Sous**, a household meal-planning app. It manages households, pantries and pantry items, item categories, recipes (including importing recipes from a URL), meal plans, shopping lists and AI-powered pantry suggestions. Clients get live updates over Server-Sent Events.

## Stack

- **Runtime:** Node.js 22 (see `.nvmrc`) with TypeScript
- **HTTP:** Express 5
- **Database:** PostgreSQL via Prisma ORM 6 (with the Prisma Accelerate extension)
- **Auth:** Clerk (`@clerk/express`)
- **AI:** Vercel AI SDK with the OpenAI provider
- **Recipe import:** Puppeteer (headless Chromium) and Cheerio for scraping
- **Ingredient parsing:** a Python helper (`python/parser.py`) built on [`ingredient-parser-nlp`](https://pypi.org/project/ingredient-parser-nlp/), called from Node with `spawnSync`

## Project layout

```
src/
  server.ts        Entry point (listens on HOST:PORT)
  app.ts           Express app, middleware and route mounting
  routes/          Route definitions
  controllers/     Request handling and household access checks
  services/        Business logic and Prisma queries
  middleware/      Auth middleware
prisma/
  schema/          Multi-file Prisma schema and migrations
  seed.ts          Seed script
  index.ts         Shared Prisma client
python/            Ingredient parser and scraper helpers (Python)
utils/             Constants, SSE broadcasting, AI and date helpers
types/             Shared type declarations
```

## Getting started

### Prerequisites

- Node.js 22 (`nvm use`)
- A PostgreSQL database
- Python 3 for the ingredient parser
- A Clerk application (publishable and secret keys)
- An OpenAI API key, for the AI routes

### 1. Install dependencies

```bash
npm install
```

Set up the Python environment for the ingredient parser:

```bash
python3 -m venv python/venv
python/venv/bin/pip install -r python/requirements.txt
```

### 2. Configure the environment

Create a `.env` file in the project root (all `*.env*` files are git-ignored). See [Environment variables](#environment-variables) below.

### 3. Set up the database

```bash
npx prisma generate
npm run migrate
```

Optionally seed the database for your Clerk user. Set `SEED_USER_ID` to your Clerk user ID first:

```bash
npx prisma db seed
```

### 4. Run the server

```bash
npm run dev
```

The server listens on `http://0.0.0.0:3000` by default.

## Environment variables

| Variable | Required | Description |
| --- | --- | --- |
| `DATABASE_URL` | Yes | PostgreSQL connection string used by Prisma. |
| `CLERK_PUBLISHABLE_KEY` | Yes | Clerk publishable key. |
| `CLERK_SECRET_KEY` | Yes | Clerk secret key, used to verify requests. |
| `OPENAI_API_KEY` | For AI routes | OpenAI key for `/ai/*` suggestions. |
| `NLP_PYTHON_PATH` | For ingredient parsing | Python interpreter used to run the parser, e.g. `python/venv/bin/python`. Defaults to `python`. |
| `NLP_PARSER_PATH` | For ingredient parsing | Path to the parser script, e.g. `python/parser.py`. Required when saving recipes with ingredients. |
| `PORT` | No | Port to listen on. Defaults to `3000` (the Docker image sets `8080`). |
| `HOST` | No | Host to bind. Defaults to `0.0.0.0`. |
| `EXPIRATION_WINDOW_DAYS` | No | How many days ahead an item counts as "expiring soon". Defaults to `4`. |
| `SEED_USER_ID` | For seeding | Clerk user ID that `prisma db seed` creates data for. |
| `PRISMA_GENERATE_NO_ENGINE` | No | Set in Docker/Railway builds where the client is generated with `--no-engine`. |

Local `.env` files may also hold `DEV_DATABASE_URL` / `PROD_DATABASE_URL` (and `*_POSTGRES_URL`) as convenience copies; the app itself only reads `DATABASE_URL`.

## Scripts

| Script | What it does |
| --- | --- |
| `npm run dev` | Runs the server with `ts-node-dev`, restarting on changes. |
| `npm start` | Runs the server once with `ts-node`. |
| `npm run build` | Compiles TypeScript to `dist/`. |
| `npm run dist` | Runs the compiled server (`node src/server.js`, run from inside `dist/`). |
| `npm run migrate` | Applies pending migrations (`prisma migrate deploy`). |
| `npm run docker:rebuild` | Builds, rebuilds the `soupi` Docker image and runs it on port 8080 using `.env-docker`. |

To create a new migration after changing the schema in `prisma/schema/`:

```bash
npx prisma migrate dev --name <migration_name>
```

## API overview

User and household-scoped routes use the Clerk session, and household-scoped routes check that the signed-in user belongs to the household. `/meta`, `/ai/*` and `/events/*` currently do not check auth.

| Area | Routes |
| --- | --- |
| Meta | `GET /meta` |
| User | `GET /user`, `POST /user`, `POST /user/sync` |
| Household | `POST /household/:householdId/join` |
| Pantry | `GET /household/:householdId/pantry` (the household's default pantry), `POST /household/:householdId/pantry/:pantryId`, `GET .../pantry/:pantryId/items`, `GET .../pantry/:pantryId/items/:itemId` |
| Categories | `/household/:householdId/pantry/:pantryId/category` |
| Shopping list | `GET /household/:householdId/pantry/:pantryId/shopping-list` |
| Recipes | `/household/:householdId/recipes` (CRUD, `from-url` import, tags, `/:id/made`) |
| Plans | `/household/:householdId/plan` (days and recipes on days) |
| AI | `GET /ai/suggestions/:pantryId`, `GET /ai/expiring-items/:pantryId` |
| Events | `GET /events/:householdId` (Server-Sent Events stream) |

### Default pantry

Each household has one pantry flagged `isDefault`, created alongside the household when a user signs up. `GET /household/:householdId/pantry` returns that pantry with its active items and categories. If no pantry is flagged, it falls back to the household's oldest active pantry.

## Deployment

The dev instance runs on [Railway](https://railway.app) from the `Dockerfile`. The image:

1. Installs system Chromium for Puppeteer (`PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium`).
2. Creates a Python venv at `/opt/venv` and installs `python/requirements.txt`.
3. Runs `npm ci` and `npm run build`, then generates the Prisma client in `dist/` with `--no-engine`.
4. Starts `node dist/src/server.js` on `PORT` (8080 by default; Railway injects its own `PORT`).

Set the environment variables above in the Railway service. In the container, use `NLP_PYTHON_PATH=/opt/venv/bin/python` and `NLP_PARSER_PATH=/app/python/parser.py`.

Run migrations against the target database before or after deploying:

```bash
DATABASE_URL=<target database url> npm run migrate
```

To build and run the image locally:

```bash
npm run docker:rebuild
```

## License

MIT
