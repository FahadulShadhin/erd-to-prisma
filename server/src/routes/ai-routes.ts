import { randomUUID } from 'node:crypto'
import { Router, type Request, type Response } from 'express'
import { ipKeyGenerator, rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import { aiProviderConfig, config } from '../config.js'
import {
  AIGateError,
  AIProviderError,
  generateAIResponse,
  type AIProgressMode,
  type AIStreamStage,
  type AIToolEvent,
} from '../ai/openai-client.js'
import {
  aiConversationHistorySchema,
  aiDiagramContextSchema,
  InvalidAIResponseError,
} from '../ai/validate.js'
import { validatePrismaSchema } from '../ai/capabilities/validate-prisma-schema.js'

const router = Router()
const generateRequestSchema = z.object({
  prompt: z.string().trim().min(10).max(4000),
  currentDiagram: aiDiagramContextSchema.optional(),
  history: aiConversationHistorySchema.optional(),
}).strict()
const validateSchemaRequestSchema = z.object({
  schema: z.string().trim().min(1).max(50_000),
}).strict()

const userOrIpKeyGenerator = (request: Request) => request.user
  ? `user:${request.user.id}`
  : `ip:${ipKeyGenerator(request.ip ?? '127.0.0.1')}`

const aiRateLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: userOrIpKeyGenerator,
  handler: (_request, response) => {
    response.status(429).json({ error: 'AI generation limit reached. Try again later.' })
  },
})

const schemaValidationRateLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 120,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: userOrIpKeyGenerator,
  handler: (_request, response) => {
    response.status(429).json({ error: 'Schema validation limit reached. Try again later.' })
  },
})

function isSameOrigin(request: Request, response: Response): boolean {
  if (request.get('origin') === config.APP_ORIGIN) return true
  response.status(403).json({ error: 'Request origin not allowed.' })
  return false
}

router.get('/api/ai/status', (_request, response) => {
  response.setHeader('Cache-Control', 'no-store')
  response.json({ enabled: aiProviderConfig.enabled })
})

router.post('/api/ai/validate-schema', schemaValidationRateLimit, async (request, response) => {
  if (!isSameOrigin(request, response)) return

  const parsed = validateSchemaRequestSchema.safeParse(request.body)
  if (!parsed.success) {
    response.status(400).json({ error: 'Provide a Prisma schema no larger than 50000 characters.' })
    return
  }

  const requestId = randomUUID()
  try {
    const result = await validatePrismaSchema(parsed.data.schema)
    console.info(JSON.stringify({
      event: 'ai.application_capability.completed',
      capability: 'prisma_schema_validation',
      requestId,
      valid: result.valid,
      errorCount: result.errors.length,
    }))
    response.json(result)
  } catch (error) {
    console.error(JSON.stringify({
      event: 'ai.application_capability.failed',
      capability: 'prisma_schema_validation',
      requestId,
      errorType: error instanceof Error ? error.name : 'UnknownError',
    }))
    response.status(503).json({ error: 'Prisma schema validation is unavailable. Try again later.' })
  }
})

router.post('/api/ai/generate', aiRateLimit, async (request, response) => {
  if (!isSameOrigin(request, response)) return

  const parsed = generateRequestSchema.safeParse(request.body)
  if (!parsed.success) {
    response.status(400).json({ error: 'Enter a prompt between 10 and 4000 characters.' })
    return
  }

  response.status(200)
  response.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
  response.setHeader('Cache-Control', 'no-store, no-cache, no-transform')
  response.setHeader('Connection', 'keep-alive')
  response.setHeader('X-Accel-Buffering', 'no')
  response.flushHeaders()

  const abortController = new AbortController()
  const requestId = randomUUID()
  response.on('close', () => {
    if (!response.writableEnded) abortController.abort()
  })

  const sendEvent = (event: {
    type: 'stage'
    stage: AIStreamStage
    mode: AIProgressMode
  } | {
    type: 'progress'
    stage: AIStreamStage
    mode: AIProgressMode
    contentLength: number
    content: string
  } | {
    type: 'tool'
    event: AIToolEvent
  } | {
    type: 'result'
    result: Awaited<ReturnType<typeof generateAIResponse>>
  } | {
    type: 'error'
    error: string
  }) => {
    if (!response.writableEnded && !response.destroyed) {
      response.write(`data: ${JSON.stringify(event)}\n\n`)
    }
  }

  try {
    const result = await generateAIResponse(
      parsed.data.prompt,
      parsed.data.currentDiagram ?? { tables: [], relations: [], enums: [] },
      parsed.data.history ?? [],
      abortController.signal,
      (stage, mode) => sendEvent({ type: 'stage', stage, mode }),
      (stage, mode, contentLength, content) => sendEvent({ type: 'progress', stage, mode, contentLength, content }),
      (event) => sendEvent({ type: 'tool', event }),
    )
    sendEvent({ type: 'result', result })
    response.end()
  } catch (error) {
    if (abortController.signal.aborted) return
    if (error instanceof InvalidAIResponseError) {
      console.warn('AI provider returned an invalid response:', error.reason)
      sendEvent({ type: 'error', error: 'The AI provider returned an invalid response. Try again.' })
    } else if (error instanceof AIGateError) {
      console.warn(JSON.stringify({
        event: 'ai.prisma_gate.rejected',
        requestId,
        errorCount: error.errors.length,
      }))
      const details = error.errors.join('\n').slice(0, 1500)
      sendEvent({
        type: 'error',
        error: `${error.message}${details ? `\n${details}` : ''}`,
      })
    } else if (error instanceof AIProviderError) {
      console.error('AI provider request failed:', error)
      sendEvent({ type: 'error', error: error.message })
    } else {
      console.error('Error in /api/ai/generate route:', error)
      sendEvent({ type: 'error', error: 'The AI provider could not complete the request. Try again later.' })
    }
    response.end()
  }
})

export { router as aiRouter }
