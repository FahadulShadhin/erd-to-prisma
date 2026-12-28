import express from 'express'
import request from 'supertest'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/config.js', () => ({
  config: {
    APP_ORIGIN: 'http://localhost:5173',
    NODE_ENV: 'test',
  },
  aiProviderConfig: {
    enabled: true,
    apiKey: 'test-placeholder',
    baseURL: 'http://localhost:1234/v1',
    model: 'test-model',
  },
}))

const generateMock = vi.hoisted(() => vi.fn())

vi.mock('../src/ai/openai-client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/ai/openai-client.js')>()
  return {
    ...actual,
    generateAIResponse: generateMock,
  }
})

import { AIGateError } from '../src/ai/openai-client.js'
import type { AIGenerationResult } from '../src/ai/validate.js'
import { aiRouter } from '../src/routes/ai-routes.js'

const origin = 'http://localhost:5173'

function createApp() {
  const app = express()
  app.use(express.json())
  app.use(aiRouter)
  return app
}

function parseEvents(text: string): Array<Record<string, unknown>> {
  return text
    .split('\n\n')
    .map((block) => block.trim())
    .filter((block) => block.startsWith('data: '))
    .map((block) => JSON.parse(block.slice('data: '.length)) as Record<string, unknown>)
}

const diagramResult: AIGenerationResult = {
  intent: 'replace',
  removeTables: [],
  message: 'Created a user table.',
  explanationSteps: ['Added a user table.'],
  diagram: {
    tables: [{
      name: 'user',
      fields: [{
        name: 'id',
        type: 'Int_autoinc',
        pk: true,
        fk: false,
        nullable: false,
        unique: true,
        index: false,
      }],
    }],
    relations: [],
    enums: [],
  },
  qualityFindings: [],
}

beforeEach(() => {
  generateMock.mockReset()
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('POST /api/ai/generate SSE stream', () => {
  it('streams tool activity and maps a Prisma gate rejection to an SSE error', async () => {
    generateMock.mockImplementation(async (
      _prompt: string,
      _diagram: unknown,
      _history: unknown,
      _signal: AbortSignal | undefined,
      onStage?: (stage: string, mode: string) => void,
      _onProgress?: unknown,
      onToolEvent?: (event: Record<string, unknown>) => void,
    ) => {
      onStage?.('diagram_generation', 'diagram')
      onToolEvent?.({ id: 1, tool: 'analyze_diagram', status: 'started', iteration: 0 })
      onToolEvent?.({
        id: 1,
        tool: 'analyze_diagram',
        status: 'completed',
        iteration: 0,
        summary: '0 findings',
        durationMs: 4,
      })
      onStage?.('diagram_validation', 'diagram')
      onStage?.('prisma_generation', 'diagram')
      onStage?.('prisma_validation', 'diagram')
      throw new AIGateError(diagramResult, ['model User has an invalid field'])
    })

    const response = await request(createApp())
      .post('/api/ai/generate')
      .set('Origin', origin)
      .send({ prompt: 'Create a user table with an id field.' })

    expect(response.status).toBe(200)
    expect(response.headers['content-type']).toContain('text/event-stream')
    const events = parseEvents(response.text)
    expect(events.map((event) => event.type)).toEqual([
      'stage',
      'tool',
      'tool',
      'stage',
      'stage',
      'stage',
      'error',
    ])
    expect(events.filter((event) => event.type === 'tool')).toEqual([
      {
        type: 'tool',
        event: { id: 1, tool: 'analyze_diagram', status: 'started', iteration: 0 },
      },
      {
        type: 'tool',
        event: {
          id: 1,
          tool: 'analyze_diagram',
          status: 'completed',
          iteration: 0,
          summary: '0 findings',
          durationMs: 4,
        },
      },
    ])
    expect(events.filter((event) => event.type === 'stage').map((event) => event.stage)).toEqual([
      'diagram_generation',
      'diagram_validation',
      'prisma_generation',
      'prisma_validation',
    ])
    const errorEvent = events.at(-1)
    expect(errorEvent).toMatchObject({ type: 'error' })
    expect(String(errorEvent?.error)).toContain('did not validate')
    expect(String(errorEvent?.error)).toContain('model User has an invalid field')
    expect(events.some((event) => event.type === 'result')).toBe(false)
  })

  it('streams a successful result after tool and Prisma validation stages', async () => {
    generateMock.mockImplementation(async (
      _prompt: string,
      _diagram: unknown,
      _history: unknown,
      _signal: AbortSignal | undefined,
      onStage?: (stage: string, mode: string) => void,
      _onProgress?: unknown,
      onToolEvent?: (event: Record<string, unknown>) => void,
    ) => {
      onStage?.('conversation_generation', 'conversation')
      onToolEvent?.({
        id: 1,
        tool: 'search_documentation',
        status: 'completed',
        iteration: 0,
        summary: 'Prisma relations',
        durationMs: 2,
      })
      onStage?.('conversation_validation', 'conversation')
      return {
        intent: 'conversation',
        message: 'Consider indexing query columns.',
        suggestions: ['Review slow queries'],
        qualityFindings: [],
      }
    })

    const response = await request(createApp())
      .post('/api/ai/generate')
      .set('Origin', origin)
      .send({
        prompt: 'What improvements would you recommend for this diagram?',
        currentDiagram: { tables: [], relations: [], enums: [] },
        history: [],
      })

    expect(response.status).toBe(200)
    const events = parseEvents(response.text)
    expect(events.at(-1)).toMatchObject({
      type: 'result',
      result: {
        intent: 'conversation',
        message: 'Consider indexing query columns.',
      },
    })
    expect(events.some((event) => event.type === 'tool')).toBe(true)
  })

  it('maps provider errors to an SSE error event', async () => {
    const { AIProviderError } = await import('../src/ai/openai-client.js')
    generateMock.mockRejectedValue(new AIProviderError('The AI provider is busy.', 503))

    const response = await request(createApp())
      .post('/api/ai/generate')
      .set('Origin', origin)
      .send({ prompt: 'Create a user table with an id field.' })

    const events = parseEvents(response.text)
    expect(events).toEqual([{ type: 'error', error: 'The AI provider is busy.' }])
  })
})
