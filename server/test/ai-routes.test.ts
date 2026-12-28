import express, { type ErrorRequestHandler } from 'express'
import request from 'supertest'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const aiState = vi.hoisted(() => ({
  enabled: true,
  apiKey: 'test-placeholder',
  baseURL: 'http://localhost:1234/v1',
  model: 'test-model',
}))

vi.mock('../src/config.js', () => ({
  config: {
    APP_ORIGIN: 'http://localhost:5173',
    NODE_ENV: 'test',
  },
  aiProviderConfig: aiState,
}))

import { aiRouter } from '../src/routes/ai-routes.js'

const origin = 'http://localhost:5173'
const validSchema = `generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

model User {
  id Int @id @default(autoincrement())
}
`

function createApp() {
  const app = express()
  app.use(express.json())
  app.use(aiRouter)
  const errorHandler: ErrorRequestHandler = (error, _request, response, next) => {
    if (response.headersSent) {
      next(error)
      return
    }
    response.status(500).json({ error: 'Internal server error.' })
  }
  app.use(errorHandler)
  return app
}

beforeEach(() => {
  aiState.enabled = true
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('GET /api/ai/status', () => {
  it('reports whether AI is enabled without caching', async () => {
    const app = createApp()
    const enabled = await request(app).get('/api/ai/status')
    expect(enabled.status).toBe(200)
    expect(enabled.headers['cache-control']).toBe('no-store')
    expect(enabled.body).toEqual({ enabled: true })

    aiState.enabled = false
    const disabled = await request(app).get('/api/ai/status')
    expect(disabled.body).toEqual({ enabled: false })
  })
})

describe('POST /api/ai/validate-schema', () => {
  it('requires the configured app origin', async () => {
    const response = await request(createApp())
      .post('/api/ai/validate-schema')
      .send({ schema: validSchema })

    expect(response.status).toBe(403)
  })

  it('rejects missing, empty, oversized, or extra payload properties', async () => {
    const app = createApp()
    const missing = await request(app)
      .post('/api/ai/validate-schema')
      .set('Origin', origin)
      .send({})
    expect(missing.status).toBe(400)

    const extra = await request(app)
      .post('/api/ai/validate-schema')
      .set('Origin', origin)
      .send({ schema: validSchema, extra: true })
    expect(extra.status).toBe(400)

    const oversized = await request(app)
      .post('/api/ai/validate-schema')
      .set('Origin', origin)
      .send({ schema: 'a'.repeat(50_001) })
    expect(oversized.status).toBe(400)
  })

  it('validates a schema and reports Prisma errors', async () => {
    const app = createApp()
    const valid = await request(app)
      .post('/api/ai/validate-schema')
      .set('Origin', origin)
      .send({ schema: validSchema })
    expect(valid.status).toBe(200)
    expect(valid.body).toEqual({ valid: true, errors: [] })

    const invalid = await request(app)
      .post('/api/ai/validate-schema')
      .set('Origin', origin)
      .send({ schema: validSchema.replace('@id', '@idx') })
    expect(invalid.status).toBe(200)
    expect(invalid.body.valid).toBe(false)
    expect(invalid.body.errors.length).toBeGreaterThan(0)
  })
})

describe('POST /api/ai/generate request validation', () => {
  it('requires the configured app origin', async () => {
    const response = await request(createApp())
      .post('/api/ai/generate')
      .send({ prompt: 'Create a school ERD with students and courses.' })

    expect(response.status).toBe(403)
  })

  it('rejects prompts that are too short, too long, or malformed', async () => {
    const app = createApp()
    const short = await request(app)
      .post('/api/ai/generate')
      .set('Origin', origin)
      .send({ prompt: 'short' })
    expect(short.status).toBe(400)

    const long = await request(app)
      .post('/api/ai/generate')
      .set('Origin', origin)
      .send({ prompt: 'a'.repeat(4001) })
    expect(long.status).toBe(400)

    const extra = await request(app)
      .post('/api/ai/generate')
      .set('Origin', origin)
      .send({ prompt: 'Create a school ERD with students.', extra: true })
    expect(extra.status).toBe(400)
  })
})
