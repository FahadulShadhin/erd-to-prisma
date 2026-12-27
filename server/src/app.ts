import { existsSync } from 'node:fs'
import { join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import connectPgSimple from 'connect-pg-simple'
import cors from 'cors'
import express, { type ErrorRequestHandler } from 'express'
import rateLimit from 'express-rate-limit'
import session from 'express-session'
import helmet from 'helmet'
import { passport } from './auth/passport.js'
import { config } from './config.js'
import { pool } from './db/pool.js'
import { authRouter } from './routes/auth-routes.js'
import { diagramRouter } from './routes/diagram-routes.js'
import { aiRouter } from './routes/ai-routes.js'

const sessionCookieName = 'erd_to_prisma.sid'
const PostgreSqlSessionStore = connectPgSimple(session)
const frontendDistPath = fileURLToPath(new URL('../../dist', import.meta.url))
const frontendIndexPath = join(frontendDistPath, 'index.html')
const hasFrontendBuild = existsSync(frontendIndexPath)
const app = express()

app.disable('x-powered-by')
app.set('trust proxy', config.NODE_ENV === 'production' ? 1 : false)
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        connectSrc: ["'self'", 'https://registry.npmjs.org'],
        imgSrc: ["'self'", 'data:', 'https://avatars.githubusercontent.com'],
      },
    },
  }),
)
app.use(
  cors({
    origin: config.APP_ORIGIN,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'If-Match'],
  }),
)

if (hasFrontendBuild) {
  app.get('/', (_request, response) => {
    response.redirect(302, '/web/')
  })
  app.get(['/web', '/web/'], (_request, response) => {
    response.setHeader('Cache-Control', 'no-cache')
    response.sendFile(frontendIndexPath)
  })
  app.use(
    '/web',
    express.static(frontendDistPath, {
      index: false,
      redirect: false,
      setHeaders: (response, filePath) => {
        if (filePath.endsWith(`${sep}index.html`)) {
          response.setHeader('Cache-Control', 'no-cache')
        } else if (filePath.includes(`${sep}assets${sep}`)) {
          response.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
        } else {
          response.setHeader('Cache-Control', 'public, max-age=3600')
        }
      },
    }),
  )
} else if (config.NODE_ENV === 'production') {
  console.warn(`Frontend build not found at ${frontendDistPath}. Run "pnpm build" before starting the server.`)
}

app.use(express.json({ limit: '1mb' }))
app.use(
  session({
    name: sessionCookieName,
    secret: config.SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    store: new PostgreSqlSessionStore({
      pool,
      tableName: 'user_sessions',
      createTableIfMissing: false,
    }),
    cookie: {
      httpOnly: true,
      secure: config.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: 7 * 24 * 60 * 60 * 1000,
    },
  }),
)
app.use(passport.initialize())
app.use(passport.session())

const apiRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 120,
  standardHeaders: true,
  legacyHeaders: false,
})

app.get('/healthz', apiRateLimit, async (_request, response) => {
  await pool.query('SELECT 1')
  response.json({ status: 'ok' })
})

app.use(authRouter)
app.use(diagramRouter)
app.use(aiRouter)

app.use((_request, response) => {
  response.status(404).json({ error: 'Not found.' })
})

const errorHandler: ErrorRequestHandler = (error: unknown, _request, response, next) => {
  const errorName = error instanceof Error ? error.name : 'UnknownError'
  console.error(`Unhandled API error (${errorName}).`)
  if (response.headersSent) {
    next(error)
    return
  }
  response.status(500).json({ error: 'Internal server error.' })
}

app.use(errorHandler)

export { app }
