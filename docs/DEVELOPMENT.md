# Development Guide

## Prerequisites

- Node.js 22 or later
- pnpm
- Docker and Docker Compose only for container validation

## Local workflow

```bash
pnpm install
pnpm dev
pnpm lint
pnpm build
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

Run the complete local stack in containers:

```bash
docker compose up --build
```

This starts PostgreSQL, runs migrations, then starts the API and frontend.
Open `http://localhost:8080/web` (the root redirects there). GitHub login
requires `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` from the shell or a root
`.env` file, plus an OAuth callback URL of
`http://localhost:8080/auth/github/callback`. Compose keeps both OAuth origins
on port 8080; Nginx proxies requests to the API's internal port 3001.

Stop with `docker compose down`; the database volume remains. Use
`docker compose down -v` only when you intend to remove the local database.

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

## Before submitting

- `pnpm lint`
- `pnpm build`
- Relevant manual smoke test
- Review the diff for generated or dependency artifacts
