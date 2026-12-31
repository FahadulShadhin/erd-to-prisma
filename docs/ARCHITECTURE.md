# Architecture

![Project architecture overview](./architecture-overview.svg)

## Overview

ERD to Prisma is a Vite SPA served under `/web` by the same Express application that hosts the API. React Flow provides the visual canvas; React state and `NodesContext` carry diagram mutations. The API handles GitHub authentication and stores user/provider identity, sessions, and user-owned diagrams in PostgreSQL.

## Main runtime flow

```text
App
  -> React Flow provider/canvas
  -> Sidebar
       -> AuthControl
            -> Express GitHub OAuth/session API
                 -> PostgreSQL users, OAuth identities, sessions, and diagrams
       -> typed diagram API
            -> owner-scoped PostgreSQL diagram queries
       -> AI generation API
            -> configured OpenAI-compatible provider (Hugging Face code default;
               current demo uses local LM Studio with gpt-oss-20b)
            -> bounded tool loop
                 analyze_diagram · search_documentation ·
                 validate_prisma_schema
            -> server Prisma schema generation + validate gate
            -> validated discussion reply shown in chat, or gate-approved
               ERD JSON applied through the existing canvas state
       -> generatePrismaSchema(nodes, edges, enums)
       -> generateRawSql(nodes, edges)
       -> generateSqlAlchemyModels(nodes, edges, enums)
       -> PrismaModal
            -> copy/download schema.prisma, schema.sql, or models.py
            -> generateExpressTemplates(schema)
                 -> JSZip download
```

The application is rendered from `src/main.tsx` and initialized in `src/App.tsx`.
Vite uses `/web/` as its public base path in both development and production,
so the browser app and its assets live under `/web` while API and OAuth requests
remain at the origin root.

## State ownership

`FlowCanvasWrapper` in `src/App.tsx` owns:

- The active diagram id and the authenticated user's diagram list.
- React Flow `nodes`, `edges`, and `onNodesChange`/`onEdgesChange`.
- Diagram-wide enum definitions.
- Field dropdown and enum editor UI state.
- Per-user diagram cache and browser-local theme preference.

It injects callback functions into node data and exposes shared data through `NodesContext`.

`NodesContext` is a bridge for components such as `TableNode` and `TypeDropdown`. It is not a replacement for React Flow or the application state in `App.tsx`.

AI ERD generation is available to guests and signed-in users when the API
reports it enabled. Sign-in is only required to save diagrams to an account.
The feature uses a conversational panel docked on the right, with recent turns
and the current diagram sent as context. The server exposes three bounded tools
to the model — `analyze_diagram`, `search_documentation`, and
`validate_prisma_schema` — and streams progress stages plus tool activity over
SSE. Providers that reject tool calling fall back to a single no-tools request
with deterministic ERD findings and documentation summaries in context. Before
an ERD result is applied, the server generates `schema.prisma` and runs the
Prisma CLI validator as a gate; schema failures are reported in chat and never
change the canvas.

The chat shows progress stages and applies the diagram only after server-side
validation. Reasoning status is shown only when the provider streams a separate
reasoning delta; the reasoning content itself is never exposed. Providers that
do not stream that signal move directly from thinking to generation. The
assistant's response includes a concise summary and numbered, user-facing
explanation steps for key modeling choices without exposing private
chain-of-thought. The sidebar and chat panel can be resized with their
dividers. The model can infer whether a request creates a new ERD or updates
the current one. Updates preserve existing diagram items that were not changed;
replacement requires confirmation before the current canvas is cleared. The
frontend fits the canvas to show applied results. Explicit table deletions
remove their connected relations and derived junction tables. The provider
endpoint, model, and API key are configured on the server. See
[AI integration architecture](./AI_ARCHITECTURE.md) for its data flow and
design decisions.

`App` resolves the session before rendering a workspace. Signed-in startup loads
the user's diagrams from the API before mounting the canvas; signed-out users
start with a fresh in-memory diagram. `AuthControl` starts GitHub sign-in and
signs out. The API stores only the application user ID in its PostgreSQL-backed
session; provider tokens are not stored.

## Diagram data

Core types live in `src/types.ts`:

- `Field`: field name, Prisma type, primary/foreign key flags, nullable, unique, and optional index.
- `DiagramListItem`: lightweight id/name pair for sidebar display.

React Flow `Node` data contains `TableNodeData`, which is defined in `src/components/TableNode.tsx`. Its fields and callbacks describe a table and how it edits itself.

React Flow `Edge` data contains a `relationType` of `one-to-one` or `one-to-many`. Selecting many-to-many opens a confirmation to replace the edge with a junction table and two one-to-many edges. Junction tables are read-only on the canvas: their name and fields cannot be edited. They can be deleted with the header cross icon or the Delete key. The name and fields are derived from the connected tables and update when those tables' names or primary keys change. Deleting either connected table also deletes its junction table.

## Persistence

PostgreSQL is the source of truth for signed-in users. The authenticated diagram
API derives ownership from the session, and all create, update, and delete
queries are scoped by that owner. Updates and deletes use the diagram's separate
integer version to reject stale writes. The diagram entity remains exactly
`id`, `name`, `updatedAt`, `nodes`, `edges`, and `enums`.

`src/services/diagram-api.ts` owns the typed HTTP boundary and stores a cache
under `erd-to-prisma:diagrams:<user-id>`. A confirmed server load refreshes that
cache. It is not used to initialize a workspace while the API is available;
when the API is unavailable, the signed-in user's cache may be shown with an
offline indicator. Guest edits are in-memory only.

The former unscoped `erd-to-prisma:diagrams` format and legacy
`erd-to-prisma:flow` format are read only as explicit import candidates after
sign-in. They are never automatically uploaded or treated as the signed-in
workspace. The theme remains browser-local under `erd-to-prisma:theme`.

When changing persisted shapes:

1. Update the relevant runtime types.
2. Keep API validation compatible with React Flow properties, including
   optional `measured`, `selected`, and `dragging`.
3. Keep browser cache parsing user-scoped and preserve the explicit legacy
   import path.
4. Manually verify authenticated load, edit, switch, create, rename, delete,
   import, sign-out, and account-switch flows.

## Schema generation

`src/utils/generatePrisma.ts` is the conversion boundary from React Flow data to a complete Prisma schema.

Important invariants:

- Model names are capitalized from table names.
- Field names and relation fields are emitted directly except for documented timestamp normalization and deterministic collision suffixes when generated names conflict.
- Referenced enums only are included in the generated schema.
- Primary-key strategies map to `@id` plus `autoincrement()`, `cuid()`, or `uuid()` where applicable.
- One-to-one and one-to-many relations add foreign-key fields and relation fields.
- Confirmed many-to-many relationships are represented by a junction node with two foreign-key fields, a unique constraint across those keys, and one-to-many edges from each related model.

AI diagram results are gated by the server-side generator port in
`server/src/ai/prisma-schema.ts`, which is pinned to the client generator by a
parity test in `server/test/prisma-schema-parity.test.ts`. Changes to fields,
edge data, enum data, or relation semantics must keep this generator, the
server port, and the corresponding UI in sync.

`src/utils/generateRawSql.ts` generates PostgreSQL DDL, and
`src/utils/generateSqlAlchemy.ts` generates SQLAlchemy 2.0 declarative Python
models with enums, keys, indexes, and relationships. The schema modal exposes
Prisma, SQL, and SQLAlchemy tabs for the current diagram.

## Template generation

`src/components/TemplateModal.tsx` selects JavaScript or TypeScript output. `src/utils/generateTemplates.ts`:

- Extracts model names from `model Name {` declarations.
- Renders Express routes, controllers, services, middleware, package metadata, and README files.
- Copies the generated Prisma schema into `prisma/schema.prisma`.
- Creates a JSZip archive for browser download.
- Attempts npm registry lookups and retains template/fallback versions on failure.

Raw template sources are in `src/templates/express/`. Placeholder tokens use `{{name}}` syntax and are rendered by `render`.

## Styling

- `src/App.css`: application/canvas layout.
- `src/index.css`: global baseline and theme variables.
- `src/components/styles/main.css`: component styles for sidebar, nodes, modals, dropdowns, and relation edges.

Keep class names and theme variables consistent across components. Both light and dark modes are runtime states controlled by `data-theme` on `document.documentElement`.

## Testing, CI, and evaluation

- `pnpm test` type-checks the test configuration with `tsconfig.test.json` and
  runs the Vitest + Supertest suite. It covers frontend Prisma/SQL/SQLAlchemy generation and
  AI diagram conversion, server diagram and AI routes (including SSE tool events
  and Prisma gate errors), real `prisma validate` execution, the bounded tool
  loop, server tool execution, generation-core fallback/gating, generator parity,
  database migration registration/locking/rollback behavior, and the eval
  harness validators. No database or provider key is required.
- `server/evals/` is a deterministic golden eval suite with 32 cases across
  create (8), update (8), delete (6), ambiguous (5), and prompt-injection (5).
  Validators score parse rate, real Prisma schema validity, intent accuracy,
  relation correctness, mutation/preservation checks, injection safety, token
  usage, latency, and optional USD cost.
- `pnpm eval:ai` runs the offline replay baseline: a deterministic mock model
  streams reference tool calls and responses through the real loop, tools,
  generators, validators, and `prisma validate` gate without provider calls.
  `pnpm eval:ai:live` runs the same suite against the configured
  OpenAI-compatible provider. Both support `--category`, `--limit`, and
  `--json`; live mode also supports `--base-url`, `--model`, and per-million
  pricing flags.
- `.github/workflows/ci.yml` runs `pnpm install --frozen-lockfile`, `pnpm lint`,
  `pnpm test`, `pnpm build`, and `pnpm build:server` on Node 22 with pnpm 10 for
  pushes to `main` and pull requests. On `main`, a dependent `deploy` job POSTs
  to the Render deploy hook (`RENDER_DEPLOY_HOOK_URL` secret) only after
  verification passes; `render.yaml` disables Render Auto-Deploy so GitHub
  Actions is the single deployment trigger. The root `pnpm start` script runs
  the compiled migration runner before launching the API, so pending migrations
  apply automatically on each deployment and a failed migration blocks startup.
- The README publishes the latest eval result table and labels the offline
  replay baseline separately from live model runs.

## CI/CD pipeline

![CI/CD pipeline](./ci-cd-pipeline.svg)

- Triggers: pushes to `main` and pull requests. The `ci-${{ github.ref }}` concurrency group cancels superseded runs.
- `verify` job (`ubuntu-latest`): `actions/checkout@v4`, pnpm 10 with Node 22 and a pnpm cache, `pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm test`, `pnpm build`, and `pnpm build:server`.
- `deploy` job: requires `verify` and runs only for pushes to `main`. It fails if the `RENDER_DEPLOY_HOOK_URL` secret is missing and otherwise POSTs the Render deploy hook with `curl --fail`.
- Render: `render.yaml` sets `autoDeploy: false`, so GitHub Actions is the single deployment trigger. Render builds the latest `main` commit, runs `pnpm start` (compiled migrations via `pnpm db:migrate:prod`, then the API server), and checks `/healthz`. A failed migration rolls back and prevents the new API process from starting.

Pull requests run verification only and never reach the deploy job.

## Build and deployment

- Vite builds static assets to `dist/` using the `/web/` base path.
- The Express API serves that static build at `/web` (and redirects `/` to `/web/`) in addition to the existing API routes at the origin root. Same-origin app/API hosting keeps session cookies same-site.
- `server/` is a Node.js 22+ TypeScript Express API. Both the API and frontend deploy together as one Render web service at `https://erd-to-prisma.onrender.com`; `render.yaml` defines the build and start commands.
- PostgreSQL stores application users, OAuth identities, and server sessions. Versioned SQL migrations are recorded in `schema_migrations`, applied transactionally under a PostgreSQL advisory lock, and run automatically before the API starts on Render. Use `pnpm db:migrate` locally or `pnpm db:migrate:prod` with a compiled build.
- Leave `VITE_API_BASE_URL` unset for same-origin deployments, or set it deliberately if the frontend is built for another API origin. Keep server-only OAuth/database/session settings on the API; do not expose server credentials in the Vite build.
- `pnpm build` runs `tsc -b` and `vite build`; `pnpm build:server` type-checks and builds the API; `pnpm start` applies pending compiled migrations and runs the built API server.

Generated output and dependencies should not be committed for routine source changes.
