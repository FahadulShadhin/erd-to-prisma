# ERD to Prisma

[![CI](https://github.com/FahadulShadhin/erd-to-prisma/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/FahadulShadhin/erd-to-prisma/actions/workflows/ci.yml)
[![Tests](https://img.shields.io/badge/Tests-Vitest%20%2B%20Supertest-6E9F18?logo=vitest&logoColor=white)](docs/DEVELOPMENT.md#automated-tests-and-ai-evals)
[![Deployment: Render](https://img.shields.io/badge/Deployment-Render-46E3B7?logo=render&logoColor=black)](https://erd-to-prisma.onrender.com/web)
[![Vite](https://img.shields.io/badge/Vite-7-646CFF?logo=vite&logoColor=white)](https://vite.dev/)
[![React Flow](https://img.shields.io/badge/React_Flow-12-FF0072)](https://reactflow.dev/)
[![Node.js](https://img.shields.io/badge/Node.js-22%2B-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Database-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-7F5AA6)](LICENSE)

Design a relational data model visually, then turn it into a Prisma schema.

![ERD design](public/Screenshot%202026-12-02%20at%208.16.58 PM.png)
![Prisma schema](public/Screenshot%202026-12-02%20at%208.37.55 PM.png)

## Features

- **Visual ERD editor:** entities, fields, enums, and 1:1, 1:N, or N:N relations on a React Flow canvas.
- **Prisma output:** generate `schema.prisma` from the current diagram.
- **SQL output:** generate PostgreSQL DDL as `schema.sql`.
- **SQLAlchemy output:** generate SQLAlchemy 2.0 declarative models as `models.py`.
- **Express starter:** download a generated Express + Prisma project in JavaScript or TypeScript.
- **AI generation:** describe changes in chat. The model can call three server-side tools — `analyze_diagram`, `search_documentation`, and `validate_prisma_schema` — in a bounded loop (max 3 rounds, 8 calls, 25s per tool). Diagram results must pass a server-side `prisma validate` gate before being applied; providers that reject tool calling fall back to one request with deterministic context.
- **Accounts:** GitHub sign-in saves diagrams per user in PostgreSQL. Guests can edit and use AI without signing in; for signed-in users, PostgreSQL is the source of truth and browser storage is a cache.
- **Tests and evals:** Vitest + Supertest suite, GitHub Actions CI, and a 32-case golden AI eval suite with offline replay and live modes.

## Architecture

The Express API serves the built React app under `/web`, handles GitHub OAuth, and stores identities, sessions, and owner-scoped diagrams in PostgreSQL. The same API owns the AI tool loop, server-side Prisma validation gate, and eval harness.

![Project architecture overview](docs/architecture-overview.svg)

See [Architecture](docs/ARCHITECTURE.md) and [AI architecture](docs/AI_ARCHITECTURE.md).

## Tech stack

| Area | Stack |
| --- | --- |
| Frontend | React 19, TypeScript 5.9, Vite 7, React Flow 12 |
| API | Node.js 22+, Express 5, TypeScript |
| Auth and database | GitHub OAuth, Passport, HTTP-only session cookies, PostgreSQL |
| Validation and exports | Zod, JSZip, Prisma CLI (`prisma validate`) |
| AI | OpenAI-compatible SDK, bounded tool loop, server Prisma generator port |
| Testing | Vitest, Supertest, GitHub Actions CI, golden AI evals |
| Deployment | Single Render web service, Docker Compose |
| Package manager | pnpm |

## Run locally

Requires Node.js 22+ and pnpm.

```bash
git clone https://github.com/FahadulShadhin/erd-to-prisma.git
cd erd-to-prisma
pnpm install
pnpm dev
```

Open `http://localhost:5173/web/`. The editor works as a guest without the API; sign-in, cloud saving, and AI require it.

### API setup

Start PostgreSQL and create `server/.env` with these required values:

- `DATABASE_URL`
- `SESSION_SECRET` (minimum 32 characters)
- `GITHUB_CLIENT_ID`
- `GITHUB_CLIENT_SECRET`
- `APP_ORIGIN` — e.g. `http://localhost:5173` (origin only, no `/web`)
- `API_ORIGIN` — e.g. `http://localhost:3001`

Optional: `PORT` (default `3001`), `NODE_ENV` (default `development`).

AI is optional and enabled when an API key is present:

- Default provider: Hugging Face at `https://router.huggingface.co/v1`, model `openai/gpt-oss-20b:cheapest`, using `HUGGINGFACE_API_KEY` (a token with Inference Providers permission) unless `AI_API_KEY` is set.
- Overrides: `AI_BASE_URL`, `AI_API_KEY`, `AI_MODEL`; set `AI_ENABLED=false` to disable AI.

For local LM Studio, load a model, enable API-token auth in **Developer > Server Settings**, and set:

```dotenv
AI_BASE_URL=http://localhost:1234/v1
AI_API_KEY=<your-lm-studio-token>
AI_MODEL=<model-id-from-lm-studio>
```

Run the API on the same machine as LM Studio. Keep secrets in `server/.env`; only `VITE_` variables reach the browser.

Register the GitHub OAuth callback URL as `http://localhost:3001/auth/github/callback`, then apply migrations and start the API:

```bash
pnpm db:migrate
pnpm dev:server
```

Run `pnpm dev` in another terminal. Vite proxies `/api` and `/auth` to the local API.

## AI evals

`server/evals/` contains 32 golden cases: create (8), update (8), delete (6), ambiguous (5), and prompt-injection (5). Validators check parsing, intent, Prisma schema validity through the real `prisma validate` gate, relation correctness, mutation/preservation behavior, injection safety, token usage, latency, and optional USD cost.

```bash
# Offline replay baseline; no provider calls
pnpm eval:ai

# Live run against the configured provider
pnpm eval:ai:live --category create,update --limit 5 --json eval-results.json
```

Common flags: `--category`, `--limit`, `--json`; live mode also supports `--base-url`, `--model`, `--input-cost-per-million`, and `--output-cost-per-million`.

### Latest results

| Source | Cases | Parse | Schema valid | Intent | Relations | Task success | Injection safety | Avg tokens/case | Avg latency |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Offline replay baseline (deterministic mock; not a live model) | 32 | 100.0% | 100.0% | 100.0% | 100.0% | 100.0% | 100.0% | ~5,285 (est.) | 237 ms |

The offline row verifies the harness, reference contract, tool loop, server Prisma generator, and gate; it does not measure model quality. Run `pnpm eval:ai:live` to publish a live model row.

## Deployment

### Render

The frontend and API deploy as one Render web service defined in `render.yaml`:

- App: `https://erd-to-prisma.onrender.com/web`; API: `/api/...`; OAuth: `/auth/...`; health check: `/healthz`; `/` redirects to `/web/`.
- Build: `pnpm install --frozen-lockfile --prod=false && pnpm build && pnpm build:server`
- Start: `pnpm start` — runs `pnpm db:migrate:prod` to apply pending compiled migrations before starting the API.
- Required env vars: `NODE_ENV=production`, `DATABASE_URL`, `SESSION_SECRET`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `APP_ORIGIN=https://erd-to-prisma.onrender.com`, `API_ORIGIN=https://erd-to-prisma.onrender.com`, plus optional AI vars.
- Leave `VITE_API_BASE_URL` unset (or same-origin); browser requests use `/api` and `/auth` on the current origin.
- OAuth callback: `https://erd-to-prisma.onrender.com/auth/github/callback`.
- Database migrations run automatically on every Render deploy. If a migration fails, it rolls back and the new API process does not start. The migration step is chained in the root `pnpm start` script rather than Render's `preDeployCommand`, which Render restricts to paid services.
- To add a migration, create `server/migrations/00N_name.sql`, register it in `server/src/migrations.ts`, and deploy normally. The runner records applied files in `schema_migrations` and uses a PostgreSQL advisory lock so concurrent starts do not apply a migration twice.
- Keep migrations compatible with the previous app version while a rolling deploy runs; split destructive changes across releases.

#### Automatic deployment from `main`

The `CI` GitHub Actions workflow verifies pushes to `main` with lint, tests, and both builds. Only after `verify` succeeds does its `deploy` job POST to the Render deploy hook, which deploys the latest commit on the service's connected branch (`main`). Render builds the service, runs pending database migrations, and then starts the API. Pull requests run verification but never deploy.

To enable it:

1. In the Render service settings, create a **Deploy Hook** and copy its URL.
2. In GitHub, add the repository secret `RENDER_DEPLOY_HOOK_URL` with that URL (**Settings → Secrets and variables → Actions**).
3. Keep Render Auto-Deploy disabled. `render.yaml` sets `autoDeploy: false`; for an existing service not managed by the Blueprint, also turn off **Auto-Deploy** in the Render dashboard so pushes do not deploy twice.
4. Ensure the Render service's connected branch is `main`.

### Docker Compose

```bash
docker compose up --build
```

Open `http://localhost:8080/web`. Compose starts PostgreSQL, applies migrations, runs the API, and serves the frontend through Nginx. Register the OAuth callback as `http://localhost:8080/auth/github/callback`. Compose placeholders are development-only; supply real OAuth credentials via shell env or a root `.env` for login.

Stop with `docker compose down` (add `-v` only to delete local database data).

## Commands

| Command | Purpose |
| --- | --- |
| `pnpm dev` | Start the Vite frontend |
| `pnpm dev:server` | Start the Express API in watch mode |
| `pnpm build` | Type-check and build the frontend |
| `pnpm build:server` | Build and type-check the API |
| `pnpm start` | Apply pending compiled migrations, then serve the API and built frontend from `dist/` |
| `pnpm db:migrate` | Apply PostgreSQL migrations from TypeScript source |
| `pnpm db:migrate:prod` | Apply PostgreSQL migrations from the compiled server build |
| `pnpm lint` | Run ESLint |
| `pnpm test` | Type-check tests and run Vitest |
| `pnpm eval:ai` | Run the offline AI eval baseline |
| `pnpm eval:ai:live` | Run AI evals against a live provider |
| `pnpm preview` | Preview the production frontend build |

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [AI architecture](docs/AI_ARCHITECTURE.md)
- [Development and smoke tests](docs/DEVELOPMENT.md)
- [Agent workflow guide](AGENTS.md)

## Credits

Vectors and icons by [SVG Repo](https://www.svgrepo.com).
