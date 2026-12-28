import express, { type ErrorRequestHandler, type Request, type Response, type NextFunction } from 'express'
import request from 'supertest'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const repositoryMocks = vi.hoisted(() => ({
  listDiagrams: vi.fn(),
  createDiagram: vi.fn(),
  updateDiagram: vi.fn(),
  findDiagramVersion: vi.fn(),
  deleteDiagram: vi.fn(),
}))

vi.mock('../src/config.js', () => ({
  config: {
    APP_ORIGIN: 'http://localhost:5173',
    NODE_ENV: 'test',
  },
}))

vi.mock('../src/db/diagram-repository.js', () => repositoryMocks)

import { diagramRouter } from '../src/routes/diagram-routes.js'

const origin = 'http://localhost:5173'
const diagramId = '11111111-1111-4111-8111-111111111111'
const otherDiagramId = '22222222-2222-4222-8222-222222222222'
const ownerId = 'owner-1'

const savedDiagram = {
  id: diagramId,
  name: 'School ERD',
  updatedAt: '2026-01-01T00:00:00.000Z',
  nodes: [],
  edges: [],
  enums: [],
}

const diagramContent = {
  name: 'School ERD',
  nodes: [],
  edges: [],
  enums: [],
}

function createApp(userId: string | null = ownerId) {
  const app = express()
  app.use(express.json())
  app.use((req: Request, _response: Response, next: NextFunction) => {
    if (userId) {
      req.user = {
        id: userId,
        displayName: 'Test User',
        username: 'test-user',
        email: null,
        avatarUrl: null,
      }
    }
    next()
  })
  app.use(diagramRouter)
  const errorHandler: ErrorRequestHandler = (error: unknown, _request, response, next) => {
    if (response.headersSent) {
      next(error)
      return
    }
    const errorName = error instanceof Error ? error.name : 'UnknownError'
    console.error(`Unhandled API error (${errorName}).`)
    response.status(500).json({ error: 'Internal server error.' })
  }
  app.use(errorHandler)
  return app
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('diagram API ownership and auth', () => {
  it('requires authentication for every diagram route', async () => {
    const app = createApp(null)

    await expect(request(app).get('/api/diagrams')).resolves.toMatchObject({ status: 401 })
    await expect(
      request(app).post('/api/diagrams').set('Origin', origin).send({ id: diagramId, ...diagramContent }),
    ).resolves.toMatchObject({ status: 401 })
    await expect(
      request(app)
        .put(`/api/diagrams/${diagramId}`)
        .set('Origin', origin)
        .set('If-Match', '1')
        .send(diagramContent),
    ).resolves.toMatchObject({ status: 401 })
    await expect(
      request(app)
        .delete(`/api/diagrams/${diagramId}`)
        .set('Origin', origin)
        .set('If-Match', '1'),
    ).resolves.toMatchObject({ status: 401 })
    expect(repositoryMocks.listDiagrams).not.toHaveBeenCalled()
  })

  it('lists diagrams scoped to the authenticated owner', async () => {
    const versioned = { diagram: savedDiagram, version: 1 }
    repositoryMocks.listDiagrams.mockResolvedValueOnce([versioned])
    const app = createApp('owner-42')

    const response = await request(app).get('/api/diagrams')

    expect(response.status).toBe(200)
    expect(response.headers['cache-control']).toBe('no-store')
    expect(response.body).toEqual({ diagrams: [versioned] })
    expect(repositoryMocks.listDiagrams).toHaveBeenCalledWith('owner-42')
  })
})

describe('diagram API writes', () => {
  it.each(['POST', 'PUT', 'DELETE'] as const)(
    'rejects %s requests without the configured app origin',
    async (method) => {
      const app = createApp()
      let pending
      if (method === 'POST') {
        pending = request(app).post('/api/diagrams').send({ id: diagramId, ...diagramContent })
      } else if (method === 'PUT') {
        pending = request(app)
          .put(`/api/diagrams/${diagramId}`)
          .set('If-Match', '1')
          .send(diagramContent)
      } else {
        pending = request(app).delete(`/api/diagrams/${diagramId}`).set('If-Match', '1')
      }

      const response = await pending
      expect(response.status).toBe(403)
      expect(repositoryMocks.createDiagram).not.toHaveBeenCalled()
      expect(repositoryMocks.updateDiagram).not.toHaveBeenCalled()
      expect(repositoryMocks.deleteDiagram).not.toHaveBeenCalled()
    },
  )
})

describe('POST /api/diagrams', () => {
  it('creates a diagram for the owner and returns the stored copy', async () => {
    const versioned = { diagram: savedDiagram, version: 1 }
    repositoryMocks.createDiagram.mockResolvedValueOnce(versioned)
    const app = createApp()

    const response = await request(app)
      .post('/api/diagrams')
      .set('Origin', origin)
      .send({ id: diagramId, ...diagramContent })

    expect(response.status).toBe(201)
    expect(response.body).toEqual(versioned)
    expect(repositoryMocks.createDiagram).toHaveBeenCalledWith(ownerId, {
      id: diagramId,
      ...diagramContent,
      updatedAt: expect.any(String),
    })
  })

  it('rejects invalid diagram payloads', async () => {
    const app = createApp()

    const invalidId = await request(app)
      .post('/api/diagrams')
      .set('Origin', origin)
      .send({ id: 'not-a-uuid', ...diagramContent })
    expect(invalidId.status).toBe(400)

    const extraProperty = await request(app)
      .post('/api/diagrams')
      .set('Origin', origin)
      .send({ id: diagramId, ...diagramContent, ownerId: 'attacker' })
    expect(extraProperty.status).toBe(400)

    const blankName = await request(app)
      .post('/api/diagrams')
      .set('Origin', origin)
      .send({ id: diagramId, ...diagramContent, name: '   ' })
    expect(blankName.status).toBe(400)

    expect(repositoryMocks.createDiagram).not.toHaveBeenCalled()
  })

  it('maps duplicate ids to 409', async () => {
    repositoryMocks.createDiagram.mockRejectedValueOnce({ code: '23505' })
    const app = createApp()

    const response = await request(app)
      .post('/api/diagrams')
      .set('Origin', origin)
      .send({ id: diagramId, ...diagramContent })

    expect(response.status).toBe(409)
    expect(response.body.error).toBe('A diagram with this ID already exists.')
  })

  it('returns a generic 500 when the repository fails', async () => {
    repositoryMocks.createDiagram.mockRejectedValueOnce(new Error('database unavailable'))
    const app = createApp()

    const response = await request(app)
      .post('/api/diagrams')
      .set('Origin', origin)
      .send({ id: diagramId, ...diagramContent })

    expect(response.status).toBe(500)
    expect(response.body).toEqual({ error: 'Internal server error.' })
  })
})

describe('PUT /api/diagrams/:id', () => {
  it.each([undefined, 'abc', '0', '-1', '1.5', ''])(
    'rejects a missing or invalid If-Match version (%s)',
    async (versionHeader) => {
      const app = createApp()
      let pending = request(app)
        .put(`/api/diagrams/${diagramId}`)
        .set('Origin', origin)
      if (versionHeader !== undefined) pending = pending.set('If-Match', versionHeader)

      const response = await pending.send(diagramContent)

      expect(response.status).toBe(400)
      expect(repositoryMocks.updateDiagram).not.toHaveBeenCalled()
    },
  )

  it('updates the owner-scoped diagram at the supplied version', async () => {
    const updated = {
      diagram: { ...savedDiagram, name: 'Updated ERD' },
      version: 3,
    }
    repositoryMocks.updateDiagram.mockResolvedValueOnce(updated)
    const app = createApp()

    const response = await request(app)
      .put(`/api/diagrams/${diagramId}`)
      .set('Origin', origin)
      .set('If-Match', '2')
      .send({ ...diagramContent, name: 'Updated ERD' })

    expect(response.status).toBe(200)
    expect(response.body).toEqual(updated)
    expect(repositoryMocks.updateDiagram).toHaveBeenCalledWith(ownerId, diagramId, 2, {
      ...diagramContent,
      name: 'Updated ERD',
    })
  })

  it('returns 409 when the version is stale', async () => {
    repositoryMocks.updateDiagram.mockResolvedValueOnce(null)
    repositoryMocks.findDiagramVersion.mockResolvedValueOnce(4)
    const app = createApp()

    const response = await request(app)
      .put(`/api/diagrams/${diagramId}`)
      .set('Origin', origin)
      .set('If-Match', '2')
      .send(diagramContent)

    expect(response.status).toBe(409)
    expect(response.body.error).toBe('The diagram changed elsewhere. Reload it before saving.')
    expect(repositoryMocks.findDiagramVersion).toHaveBeenCalledWith(ownerId, diagramId)
  })

  it('returns 404 when the diagram does not exist for this owner', async () => {
    repositoryMocks.updateDiagram.mockResolvedValueOnce(null)
    repositoryMocks.findDiagramVersion.mockResolvedValueOnce(null)
    const app = createApp()

    const response = await request(app)
      .put(`/api/diagrams/${otherDiagramId}`)
      .set('Origin', origin)
      .set('If-Match', '1')
      .send(diagramContent)

    expect(response.status).toBe(404)
    expect(repositoryMocks.findDiagramVersion).toHaveBeenCalledWith(ownerId, otherDiagramId)
  })

  it('rejects an invalid diagram id before touching the repository', async () => {
    const app = createApp()

    const response = await request(app)
      .put('/api/diagrams/not-a-uuid')
      .set('Origin', origin)
      .set('If-Match', '1')
      .send(diagramContent)

    expect(response.status).toBe(400)
    expect(repositoryMocks.updateDiagram).not.toHaveBeenCalled()
  })
})

describe('DELETE /api/diagrams/:id', () => {
  it('deletes with a matching version and returns 204', async () => {
    repositoryMocks.deleteDiagram.mockResolvedValueOnce(true)
    const app = createApp()

    const response = await request(app)
      .delete(`/api/diagrams/${otherDiagramId}`)
      .set('Origin', origin)
      .set('If-Match', '5')

    expect(response.status).toBe(204)
    expect(repositoryMocks.deleteDiagram).toHaveBeenCalledWith(ownerId, otherDiagramId, 5)
  })

  it('requires a valid version header', async () => {
    const app = createApp()

    const response = await request(app)
      .delete(`/api/diagrams/${otherDiagramId}`)
      .set('Origin', origin)

    expect(response.status).toBe(400)
    expect(repositoryMocks.deleteDiagram).not.toHaveBeenCalled()
  })

  it('returns 409 for a stale delete and 404 for a missing diagram', async () => {
    const app = createApp()
    repositoryMocks.deleteDiagram.mockResolvedValueOnce(false)
    repositoryMocks.findDiagramVersion.mockResolvedValueOnce(2)
    const stale = await request(app)
      .delete(`/api/diagrams/${otherDiagramId}`)
      .set('Origin', origin)
      .set('If-Match', '1')
    expect(stale.status).toBe(409)

    repositoryMocks.deleteDiagram.mockResolvedValueOnce(false)
    repositoryMocks.findDiagramVersion.mockResolvedValueOnce(null)
    const missing = await request(app)
      .delete(`/api/diagrams/${otherDiagramId}`)
      .set('Origin', origin)
      .set('If-Match', '1')
    expect(missing.status).toBe(404)
  })
})
