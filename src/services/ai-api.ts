import type {
  AIConversationMessage,
  AIGeneratedDiagram,
  AIGenerationResult,
  AIQualityFinding,
  AIBackendStreamStage,
  AIProgressMode,
  AIToolEvent,
  Field,
} from '../types'

const apiBaseUrl = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/+$/, '')

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isField(value: unknown): value is Field {
  return isRecord(value)
    && typeof value.name === 'string'
    && typeof value.type === 'string'
    && typeof value.pk === 'boolean'
    && typeof value.fk === 'boolean'
    && typeof value.nullable === 'boolean'
    && typeof value.unique === 'boolean'
    && (!('index' in value) || typeof value.index === 'boolean')
}

function isAIGeneratedDiagram(value: unknown): value is AIGeneratedDiagram {
  return isRecord(value)
    && Array.isArray(value.tables)
    && value.tables.every((table) => isRecord(table)
      && typeof table.name === 'string'
      && Array.isArray(table.fields)
      && table.fields.every(isField))
    && Array.isArray(value.relations)
    && value.relations.every((relation) => isRecord(relation)
      && (relation.type === 'one-to-one' || relation.type === 'one-to-many')
      && typeof relation.from === 'string'
      && typeof relation.to === 'string')
    && Array.isArray(value.enums)
    && value.enums.every((enumDefinition) => isRecord(enumDefinition)
      && typeof enumDefinition.name === 'string'
      && Array.isArray(enumDefinition.values)
      && enumDefinition.values.every((enumValue) => typeof enumValue === 'string'))
}

function isAIQualityFinding(value: unknown): value is AIQualityFinding {
  return isRecord(value)
    && (value.severity === 'error' || value.severity === 'warning' || value.severity === 'info')
    && typeof value.code === 'string'
    && typeof value.message === 'string'
}

function hasAIQualityFindings(value: Record<string, unknown>): boolean {
  return Array.isArray(value.qualityFindings)
    && value.qualityFindings.every(isAIQualityFinding)
}

function isAIGenerationResult(value: unknown): value is AIGenerationResult {
  if (!isRecord(value) || typeof value.intent !== 'string' || typeof value.message !== 'string') {
    return false
  }
  if (value.intent === 'conversation') {
    return hasAIQualityFindings(value)
      && Array.isArray(value.suggestions)
      && value.suggestions.length <= 8
      && value.suggestions.every((suggestion) => (
        typeof suggestion === 'string' && suggestion.trim().length > 0 && suggestion.length <= 300
      ))
  }
  return (value.intent === 'replace' || value.intent === 'update')
    && hasAIQualityFindings(value)
    && isAIGeneratedDiagram(value.diagram)
    && Array.isArray(value.removeTables)
    && value.removeTables.every((tableName) => typeof tableName === 'string')
    && (!('explanationSteps' in value)
      || (Array.isArray(value.explanationSteps)
        && value.explanationSteps.length <= 3
        && value.explanationSteps.every((step) => (
          typeof step === 'string' && step.trim().length > 0 && step.length <= 240
        ))))
}

function isAIStreamStage(value: unknown): value is AIBackendStreamStage {
  return value === 'documentation_lookup'
    || value === 'current_diagram_check'
    || value === 'diagram_generation'
    || value === 'conversation_generation'
    || value === 'diagram_validation'
    || value === 'conversation_validation'
    || value === 'prisma_generation'
    || value === 'prisma_validation'
}

function isAIProgressMode(value: unknown): value is AIProgressMode {
  return value === 'conversation' || value === 'diagram'
}

function isAIToolEvent(value: unknown): value is AIToolEvent {
  return isRecord(value)
    && typeof value.id === 'number'
    && typeof value.tool === 'string'
    && (value.status === 'started' || value.status === 'completed' || value.status === 'failed')
    && typeof value.iteration === 'number'
    && (!('summary' in value) || typeof value.summary === 'string')
    && (!('durationMs' in value) || typeof value.durationMs === 'number')
}

async function getErrorMessage(response: Response, fallback: string): Promise<string> {
  try {
    const body: unknown = await response.json()
    if (isRecord(body) && typeof body.error === 'string') return body.error
  } catch {
    // Keep the generic message when the server does not return JSON.
  }
  return fallback
}

async function readGenerationStream(
  response: Response,
  onStage?: (stage: AIBackendStreamStage, mode: AIProgressMode) => void,
  onProgress?: (stage: AIBackendStreamStage, mode: AIProgressMode, contentLength: number, content: string) => void,
  onToolEvent?: (event: AIToolEvent) => void,
): Promise<AIGenerationResult> {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('The AI service did not return a readable response stream.')

  const decoder = new TextDecoder()
  let buffer = ''
  let result: AIGenerationResult | null = null

  const processFrame = (frame: string) => {
    const data = frame
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart())
      .join('\n')
    if (!data) return

    let event: unknown
    try {
      event = JSON.parse(data) as unknown
    } catch {
      throw new Error('The AI service returned an invalid progress event.')
    }

    if (!isRecord(event) || typeof event.type !== 'string') {
      throw new Error('The AI service returned an invalid progress event.')
    }
    if (event.type === 'stage' && isAIStreamStage(event.stage) && isAIProgressMode(event.mode)) {
      onStage?.(event.stage, event.mode)
      return
    }
    if (event.type === 'progress' && isAIStreamStage(event.stage) && isAIProgressMode(event.mode) && typeof event.contentLength === 'number' && typeof event.content === 'string') {
      onProgress?.(event.stage, event.mode, event.contentLength, event.content)
      return
    }
    if (event.type === 'tool' && isAIToolEvent(event.event)) {
      onToolEvent?.({
        id: event.event.id,
        tool: event.event.tool,
        status: event.event.status,
        iteration: event.event.iteration,
        ...(event.event.summary !== undefined ? { summary: event.event.summary } : {}),
        ...(event.event.durationMs !== undefined ? { durationMs: event.event.durationMs } : {}),
      })
      return
    }
    if (event.type === 'result' && isAIGenerationResult(event.result)) {
      if (result) throw new Error('The AI service returned more than one result.')
      result = event.result
      return
    }
    if (event.type === 'error' && typeof event.error === 'string') {
      throw new Error(event.error)
    }
    throw new Error('The AI service returned an invalid progress event.')
  }

  try {
    while (true) {
      const { done, value } = await reader.read()
      buffer += decoder.decode(value, { stream: !done })
      buffer = buffer.replace(/\r\n/g, '\n')
      let frameEnd = buffer.indexOf('\n\n')
      while (frameEnd !== -1) {
        processFrame(buffer.slice(0, frameEnd))
        buffer = buffer.slice(frameEnd + 2)
        frameEnd = buffer.indexOf('\n\n')
      }
      if (done) break
    }
    if (buffer.trim()) processFrame(buffer)
  } catch (error) {
    try {
      await reader.cancel()
    } catch (cancelError) {
      console.error('Unable to cancel the invalid AI response stream:', cancelError)
    }
    throw error
  } finally {
    reader.releaseLock()
  }

  if (!result) throw new Error('The AI service ended the stream without a result.')
  return result
}

export async function fetchAIAvailability(): Promise<boolean> {
  const response = await fetch(`${apiBaseUrl}/api/ai/status`, {
    credentials: 'include',
    headers: { Accept: 'application/json' },
  })
  if (!response.ok) throw new Error('Unable to check AI availability.')

  const result: unknown = await response.json()
  if (!isRecord(result) || typeof result.enabled !== 'boolean') {
    throw new Error('The AI service returned an invalid status.')
  }
  return result.enabled
}

export async function generateAIResponse(
  prompt: string,
  currentDiagram: AIGeneratedDiagram,
  history: AIConversationMessage[],
  signal?: AbortSignal,
  onStage?: (stage: AIBackendStreamStage, mode: AIProgressMode) => void,
  onProgress?: (stage: AIBackendStreamStage, mode: AIProgressMode, contentLength: number, content: string) => void,
  onToolEvent?: (event: AIToolEvent) => void,
): Promise<AIGenerationResult> {
  const response = await fetch(`${apiBaseUrl}/api/ai/generate`, {
    method: 'POST',
    credentials: 'include',
    signal,
    headers: {
      Accept: 'text/event-stream, application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ prompt, currentDiagram, history }),
  })
  if (!response.ok) {
    throw new Error(await getErrorMessage(response, 'The AI service could not generate a diagram.'))
  }

  if (response.headers.get('content-type')?.includes('text/event-stream')) {
    return readGenerationStream(response, onStage, onProgress, onToolEvent)
  }

  const result: unknown = await response.json()
  if (!isAIGenerationResult(result)) throw new Error('The AI service returned an invalid response.')
  return result
}
