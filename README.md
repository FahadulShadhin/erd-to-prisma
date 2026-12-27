# ERD to Prisma

![Deployment: Render](https://img.shields.io/badge/Deployment-Render-46E3B7?logo=render&logoColor=black)
[![Vite](https://img.shields.io/badge/Vite-7-646CFF?logo=vite&logoColor=white)](https://vite.dev/)
[![React Flow](https://img.shields.io/badge/React_Flow-12-FF0072)](https://reactflow.dev/)
[![Node.js](https://img.shields.io/badge/Node.js-22%2B-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Database-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-7F5AA6)](LICENSE)
<!-- [![React](https://img.shields.io/badge/React-19-149ECA?logo=react&logoColor=white)](https://react.dev/) -->
<!-- [![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/) -->

Design a relational data model visually, then turn it into a Prisma schema.

![ERD design](public/Screenshot%202026-12-02%20at%208.16.58 PM.png)
![Prisma schema](public/Screenshot%202026-12-02%20at%208.37.55 PM.png)

## Project overview

ERD to Prisma is a browser-based modeling tool for developers who want to move
from an entity relationship diagram to application-ready Prisma output. It
combines an interactive React Flow canvas with schema generation, optional
GitHub accounts, and PostgreSQL-backed diagram storage.

### What it can do

- **Model visually:** create entities, edit fields and enums, and connect
  entities with one-to-one, one-to-many, and many-to-many relationships.
- **Generate Prisma:** translate entities, field types, keys, constraints,
  enums, and relationships into a `schema.prisma` file.
- **Scaffold a project:** download a generated Express + Prisma starter in
  JavaScript or TypeScript, including the schema and project structure.
- **Generate an ERD with AI as a guest:** describe an application, review
  generated tables and relationships, then add them to the current diagram.
- **Save diagrams to an account:** sign in with GitHub to create, edit, rename,
  switch, and delete diagrams that persist in PostgreSQL. Sign-in is only
  required for account-backed diagram saving.
- **Keep account data isolated:** the API scopes diagram operations to the
  authenticated user and uses version checks to reject stale updates.
- **Work as a guest:** diagrams are temporary until you sign in to save them.
  Browser storage is used as a per-user cache for confirmed cloud data, not as
  the source of truth.

## Architecture

The frontend is a static React application served by the same Express process
that hosts the API. The API handles GitHub OAuth, cookie-based sessions, and
owner-scoped diagram operations; PostgreSQL stores identities, sessions, and
diagrams. In production, one Render web service serves the app at `/web` and
the API from the service root.

![Project architecture overview](docs/architecture-overview.svg)

See the [architecture guide](docs/ARCHITECTURE.md) for state ownership,
persistence behavior, and generation details.

## Technology

| Area | Technologies |
| --- | --- |
| Frontend | React 19, TypeScript 5.9, Vite 7 |
| Diagram editor | React Flow 12 |
| API | Node.js 22, Express 5, TypeScript |
| Authentication | GitHub OAuth, Passport, HTTP-only session cookies |
| Database | PostgreSQL, versioned SQL migrations |
| Validation and exports | Zod, JSZip |
| Deployment | Render web service (Express API + `/web` static frontend), PostgreSQL |

## Run locally

### Start the frontend

Requirements: Node.js 22 or later and pnpm.

```bash
git clone https://github.com/FahadulShadhin/erd-to-prisma.git
cd erd-to-prisma
pnpm install
pnpm dev
```

Open [http://localhost:5173/web/](http://localhost:5173/web/) (the URL printed by
Vite uses the `/web/` base path). The editor can be explored as a guest; GitHub
login and cloud saving require the API and PostgreSQL setup below.

### Run the API and enable GitHub login

The API is a separate process. Start PostgreSQL, then configure these
server-side values in `server/.env`:

- `DATABASE_URL`
- `SESSION_SECRET` (at least 32 characters)
- `GITHUB_CLIENT_ID`
- `GITHUB_CLIENT_SECRET`
- `APP_ORIGIN` (for example, `http://localhost:5173`; an origin only, without `/web`)
- `API_ORIGIN` (for example, `http://localhost:3001`)
- Optional AI generation using Hugging Face: `HUGGINGFACE_API_KEY` (a token with
  Inference Providers permission). The default endpoint is Hugging Face and the
  default open-weight model is `openai/gpt-oss-20b:cheapest`.
- Optional AI settings: `AI_BASE_URL` changes the OpenAI-compatible endpoint,
  `AI_API_KEY` supplies its API key, `AI_MODEL` overrides the model ID, and
  `AI_ENABLED=false` disables generation. When using Hugging Face,
  `HUGGINGFACE_API_KEY` is used unless `AI_API_KEY` is set.
- To use a local LM Studio server instead, load a model, enable the server and
  API-token authentication in **Developer > Server Settings**, then set:

  ```dotenv
  AI_BASE_URL=http://localhost:1234/v1
  AI_API_KEY=your-lm-studio-token
  AI_MODEL=the-model-id-shown-by-lm-studio
  ```

  Run the Express API on the same Mac as LM Studio. The local API token stays
  server-side; do not put it in a `VITE_` variable or commit it.
- Optional: `PORT` (defaults to `3001`) and `NODE_ENV`

Register a GitHub OAuth app with the local callback URL
`http://localhost:3001/auth/github/callback`. Then apply migrations and start
the API:

```bash
pnpm db:migrate
pnpm dev:server
```

In another terminal, run `pnpm dev`. Keep real credentials out of Git. The
development Vite server proxies `/api` and `/auth` to the local API.

With Hugging Face, the model weights are open but hosted inference may consume
credits or incur provider charges. Check your Hugging Face account's available
credits and provider pricing before enabling it. Using LM Studio locally avoids
hosted inference charges but uses your Mac's resources.

## Deployment

The frontend and API deploy together as a single Render web service:

- **Public URLs:** the app is served at
  [https://erd-to-prisma.onrender.com/web](https://erd-to-prisma.onrender.com/web);
  API routes remain at `https://erd-to-prisma.onrender.com/api/...`, OAuth routes
  at `https://erd-to-prisma.onrender.com/auth/...`, and health checks at
  `https://erd-to-prisma.onrender.com/healthz`. Requests to `/` redirect to
  `/web/`. Netlify is no longer used.
- **Render configuration:** use the repository root as the service root
  directory with build command
  `pnpm install --frozen-lockfile --prod=false && pnpm build && pnpm build:server`
  and start command `pnpm start`. The committed `render.yaml` describes this
  single-service setup. `pnpm build` writes the frontend to `dist/`, which the
  Express server serves under `/web`.
- **Environment variables:** set `NODE_ENV=production`, `DATABASE_URL`,
  `SESSION_SECRET`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`,
  `APP_ORIGIN=https://erd-to-prisma.onrender.com`, and
  `API_ORIGIN=https://erd-to-prisma.onrender.com` on the Render service, plus
  any optional AI provider settings. Leave `VITE_API_BASE_URL` unset (or set it
  to the same origin) because the frontend calls `/api` and `/auth` on its own
  origin. A local LM Studio endpoint is reachable only by an API process
  running on that same machine.
- **Database:** run `pnpm db:migrate` against the production database before
  releasing code that depends on a new migration.
- **OAuth:** set the GitHub callback URL to
  `https://erd-to-prisma.onrender.com/auth/github/callback`. Successful sign-ins
  return to `/web/`, and failed sign-ins return to `/web/?auth=github-failed`.
  If you already have a Render service for the API, update its root directory,
  build/start commands, origins, and callback redirect rather than creating a
  second service.

### Run the full stack with Docker Compose

Docker Compose starts PostgreSQL, applies database migrations, starts the API,
and serves the frontend through Nginx:

```bash
docker compose up --build
```

Open [http://localhost:8080/web](http://localhost:8080/web). The default local
setup supports guest use; GitHub login needs real `GITHUB_CLIENT_ID` and
`GITHUB_CLIENT_SECRET` values supplied in the shell or a root `.env` file.
Register the OAuth callback as
`http://localhost:8080/auth/github/callback`. Compose configures both OAuth
origins to that address while Nginx proxies requests to the API's internal port
`3001`. Compose's placeholder OAuth values and session secret are for local
development only.

Stop the stack with `docker compose down`. The PostgreSQL volume is preserved;
use `docker compose down -v` only when you intend to delete local database
data.

## Useful commands

| Command | Purpose |
| --- | --- |
| `pnpm dev` | Start the Vite frontend |
| `pnpm dev:server` | Start the Express API in watch mode |
| `pnpm build` | Type-check and build the frontend |
| `pnpm build:server` | Build and type-check the API |
| `pnpm start` | Serve the API and built frontend from `dist/` |
| `pnpm db:migrate` | Apply PostgreSQL migrations |
| `pnpm lint` | Run ESLint |
| `pnpm preview` | Preview the production frontend build |

## Project documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Development and smoke tests](docs/DEVELOPMENT.md)
- [Agent workflow guide](AGENTS.md)

## Credits

Vectors and icons by [SVG Repo](https://www.svgrepo.com).
