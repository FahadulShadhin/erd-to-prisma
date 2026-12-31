# Development Guide

## Prerequisites

- Node.js 22 or later
- pnpm

## Local workflow

```bash
pnpm install
pnpm dev
pnpm lint
pnpm test
pnpm build
pnpm build:server
```

The Vite development server normally runs at
`http://localhost:5173/web/` because the app uses `/web/` as its base path.

For a production build preview:

```bash
pnpm build
pnpm preview
```

Open `http://localhost:4173/web/`. To exercise the Express-served production
build with the API, run `pnpm build && pnpm build:server` and then `pnpm start`
with the server environment configured; open `http://localhost:3001/web` (or
`http://localhost:$PORT/web`).

## Database migrations

Configure the server environment and apply migrations locally with:

```bash
pnpm db:migrate
```

Migrations live in `server/migrations/` and are registered in
`server/src/migrations.ts`. Add a new numbered SQL file and its registry entry
in the same change. The runner applies registered migrations transactionally
under a PostgreSQL advisory lock and records them in `schema_migrations`.

Render deployments apply pending migrations automatically because `pnpm start`
runs the compiled `pnpm db:migrate:prod` before launching the API; a failed
migration prevents the new API process from starting.

## Automated tests and AI evals

```bash
pnpm test
pnpm eval:ai
```

- `pnpm test` type-checks the test configuration and runs Vitest. It covers
  ERD-to-Prisma generation, AI diagram conversion, server validation and
  routes, real `prisma validate` execution, the bounded tool loop, the server
  Prisma gate, and the eval validators. No database or provider key is needed;
  Prisma validation tests spawn the local Prisma CLI with a temporary schema.
- `pnpm eval:ai` runs the 32-case golden prompt suite in offline replay mode.
  The deterministic replay client exercises the real tool loop, server Prisma
  generator, validators, and `prisma validate` gate without calling a provider.
- `pnpm eval:ai:live` runs the same suite against a live OpenAI-compatible
  provider. Set `AI_API_KEY` (or `HUGGINGFACE_API_KEY` for the default
  endpoint), and optionally pass `--base-url`, `--model`, `--category`,
  `--limit`, `--json`, and per-million pricing flags. The CLI reads the process
  environment first and falls back to `server/.env`; it never prints key
  values.
- Results appear in the console and can be written with `--json`. The README
  tables show the latest offline baseline and how to publish a live row.
- Run a focused test file with `pnpm exec vitest run server/test/ai-tools.test.ts`
  (or another path); `pnpm test` type-checks all tests before running Vitest.
- Continuous integration in `.github/workflows/ci.yml` runs
  `pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm test`, `pnpm build`, and
  `pnpm build:server` on Node 22 with pnpm 10 for pushes to `main` and pull
  requests. See [CI/CD pipeline](#cicd-pipeline) for the deploy stage.

## CI/CD pipeline

![CI/CD pipeline](./ci-cd-pipeline.svg)

`.github/workflows/ci.yml` runs on pushes to `main` and pull requests with
concurrency group `ci-${{ github.ref }}` and `cancel-in-progress: true`.

1. `verify` on `ubuntu-latest`: checkout, pnpm 10, Node 22 with pnpm cache,
   `pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm test`, `pnpm build`, and
   `pnpm build:server`.
2. `deploy` (main pushes only, after `verify` passes): checks the repository
   secret `RENDER_DEPLOY_HOOK_URL` and POSTs it with `curl --fail`. A missing
   secret or non-2xx response fails the job.
3. Render (`autoDeploy: false`): builds the latest `main` commit, runs
   `pnpm start` so pending compiled migrations apply before the API starts, and
   checks `/healthz`. A failed migration rolls back and blocks startup.

Pull requests run verification only and never trigger Render.
`RENDER_DEPLOY_HOOK_URL` belongs in GitHub repository secrets; never commit it.
See [Architecture](ARCHITECTURE.md#cicd-pipeline) for the system view.

## Manual feature smoke tests

### Accounts and diagram persistence

1. Sign in with GitHub and confirm the account's server diagrams load before
   the canvas is shown.
2. Create, edit, rename, and delete a diagram; reload and confirm the changes
   are still present.
3. Sign out and confirm the account's diagrams are no longer shown.
4. Sign in as another account and confirm it only sees its own diagrams.
5. If legacy browser diagrams exist, import selected diagrams and verify the
   originals remain unchanged.
6. Temporarily make the API unavailable and confirm a user-scoped cache is
   clearly marked offline; without a cache, the app offers retry instead of
   showing an empty account workspace.

### Canvas and entities

1. Create a diagram and confirm it is selectable; signed-in diagrams save to
   the account, while signed-out diagrams remain temporary.
2. Drag an Entity onto the canvas.
3. Rename the entity and add/remove fields.
4. Configure primary key, nullable, unique, and field type values.
5. Create an enum and assign it to a field.
6. Delete the enum and confirm dependent fields return to `String`.
7. Delete the entity and confirm incident edges are removed.

### Relationships

1. Connect one entity to another.
2. Open the relation selector and verify `1:1`, `1:N`, and `N:N`.
3. Reconnect an existing edge.
4. Generate Prisma output and confirm the relation fields, foreign key, and cardinality match the selector.

### Prisma output

1. Generate a schema with at least one primary key.
2. Copy and download `schema.prisma`.
3. Verify referenced enums are included and unused enums are omitted.
4. Generate Express JS and Express TS zip archives.
5. Confirm the archive contains `package.json`, `prisma/schema.prisma`, source entry points, routes, controllers, services, and middleware.

### Persistence and themes

1. Reload while signed in and confirm cloud diagrams and the local theme persist.
2. Create, rename, switch, and delete diagrams.
3. Confirm local diagram data is offered for explicit import and never replaces
   cloud data automatically.

### AI chat tools, gate, and recovery

1. With a provider configured (or LM Studio running with a token), open Chat
   and send an update request. Confirm the progress checklist shows diagram
   generation and validation, that tool activity lines appear under the
   checklist when tools run, and that the diagram changes only after the
   Prisma schema validation step completes.
2. Send a discussion prompt such as asking for improvement suggestions.
   Confirm the conversation steps appear, no canvas edit occurs, and tool
   activity still renders without blocking the reply.
3. Send an explicit delete request and confirm only the requested table and
   its connected relationships are removed.
4. If a generated schema fails validation or the provider returns an error,
   confirm the error appears in chat and the existing diagram remains
   unchanged.

## Before submitting

- `pnpm lint`
- `pnpm test`
- `pnpm build`
- `pnpm build:server`
- Relevant manual smoke test
- Review the diff for generated or dependency artifacts
