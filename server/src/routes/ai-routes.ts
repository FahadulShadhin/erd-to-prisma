import { Router, type Request, type Response } from 'express'
import { ipKeyGenerator, rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import { aiProviderConfig, config } from '../config.js'
import { AIProviderError, generateDiagram, type AIStreamStage } from '../ai/openai-client.js'
import {
  aiConversationHistorySchema,
  aiDiagramContextSchema,
  InvalidAIOutputError,
} from '../ai/validate.js'

const router = Router()
const generateRequestSchema = z.object({
  prompt: z.string().trim().min(10).max(4000),
  currentDiagram: aiDiagramContextSchema.optional(),
  history: aiConversationHistorySchema.optional(),
}).strict()

const aiRateLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (request) => request.user
    ? `user:${request.user.id}`
    : `ip:${ipKeyGenerator(request.ip ?? '127.0.0.1')}`,
  handler: (_request, response) => {
    response.status(429).json({ error: 'AI generation limit reached. Try again later.' })
  },
})

function isSameOrigin(request: Request, response: Response): boolean {
  if (request.get('origin') === config.APP_ORIGIN) return true
  response.status(403).json({ error: 'Request origin not allowed.' })
  return false
}

function requireUser(request: Request, response: Response): boolean {
  if (request.user) return true
  response.status(401).json({ error: 'Authentication required.' })
  return false
}

router.get('/api/ai/status', (_request, response) => {
  response.setHeader('Cache-Control', 'no-store')
  response.json({ enabled: aiProviderConfig.enabled })
})

router.post('/api/ai/generate', aiRateLimit, async (request, response) => {
  if (!isSameOrigin(request, response) || !requireUser(request, response)) return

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
  response.on('close', () => {
    if (!response.writableEnded) abortController.abort()
  })

  const sendEvent = (event: {
    type: 'stage'
    stage: AIStreamStage
  } | {
    type: 'result'
    result: Awaited<ReturnType<typeof generateDiagram>>
  } | {
    type: 'error'
    error: string
  }) => {
    if (!response.writableEnded && !response.destroyed) {
      response.write(`data: ${JSON.stringify(event)}\n\n`)
    }
  }

  try {
    const result = await generateDiagram(
      parsed.data.prompt,
      parsed.data.currentDiagram ?? { tables: [], relations: [], enums: [] },
      parsed.data.history ?? [],
      abortController.signal,
      (stage) => sendEvent({ type: 'stage', stage }),
    )
    sendEvent({ type: 'result', result })
    response.end()
  } catch (error) {
    if (abortController.signal.aborted) return
    if (error instanceof InvalidAIOutputError) {
      console.warn('AI provider returned an invalid diagram:', error.reason)
      sendEvent({ type: 'error', error: 'The AI provider returned an invalid diagram. Try again.' })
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
