import OpenAI from 'openai'
import { aiProviderConfig } from '../config.js'
import {
  DATABASE_DESIGN_GUIDANCE,
  buildConversationPrompt,
  buildDiagramPrompt,
  isDiscussionRequest,
} from './prompt.js'
import {
  InvalidAIResponseError,
  normalizeConversationResponse,
  validateAIResponse,
  type AIDiagramContext,
  type AIConversationMessage,
  type AIGenerationResult,
} from './validate.js'

export class AIProviderError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = 'AIProviderError'
    this.status = status
  }
}

export type AIStreamStage = 'thinking' | 'reasoning' | 'generating' | 'validating'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasReasoningContent(delta: unknown): boolean {
  if (!isRecord(delta)) return false
  return ['reasoning', 'reasoning_content'].some((key) => {
    const value = delta[key]
    return typeof value === 'string' && value.length > 0
  })
}

export async function generateAIResponse(
  prompt: string,
  currentDiagram: AIDiagramContext,
  history: AIConversationMessage[] = [],
  signal?: AbortSignal,
  onStage?: (stage: AIStreamStage) => void,
): Promise<AIGenerationResult> {
  if (!aiProviderConfig.enabled) {
    throw new AIProviderError('AI generation is not configured.', 503)
  }

  const client = new OpenAI({
    apiKey: aiProviderConfig.apiKey,
    baseURL: aiProviderConfig.baseURL,
    timeout: 60_000,
    maxRetries: 1,
  })

  const discussionRequest = isDiscussionRequest(prompt)
  let content = ''
  try {
    onStage?.('thinking')
    const stream = await client.chat.completions.create({
      model: aiProviderConfig.model,
      messages: [
        {
          role: 'system',
          content: discussionRequest
            ? `You are a database design assistant. The user wants discussion, not a canvas edit. Reply concisely in plain text or Markdown and never claim to have changed the diagram.\n\n${DATABASE_DESIGN_GUIDANCE}`
            : `You generate valid, practical relational database diagrams as JSON.\n\n${DATABASE_DESIGN_GUIDANCE}`,
        },
        {
          role: 'user',
          content: discussionRequest
            ? buildConversationPrompt(prompt, currentDiagram, history)
            : buildDiagramPrompt(prompt, currentDiagram, history),
        },
      ],
      response_format: { type: 'text' },
      temperature: 0.2,
      max_tokens: discussionRequest ? 1200 : 5000,
      stream: true,
    }, { signal })
    let hasStartedGenerating = false
    let hasStartedReasoning = false
    for await (const chunk of stream) {
      const delta = chunk.choices[0]?.delta
      if (!hasStartedGenerating && !hasStartedReasoning && hasReasoningContent(delta)) {
        hasStartedReasoning = true
        onStage?.('reasoning')
      }

      const contentDelta = delta?.content
      if (typeof contentDelta !== 'string' || contentDelta.length === 0) continue
      content += contentDelta
      if (!hasStartedGenerating) {
        hasStartedGenerating = true
        onStage?.('generating')
      }
    }
  } catch (error) {
    if (signal?.aborted) throw error
    console.error('Error generating AI response from provider:', error)
    if (error instanceof OpenAI.APIError && error.status === 429) {
      throw new AIProviderError('The AI provider is busy or its available credits are exhausted. Try again later.', 503)
    }
    throw new AIProviderError('The AI provider could not complete the request. Try again later.', 502)
  }

  if (!content.trim()) throw new InvalidAIResponseError('The provider returned an empty response.')
  try {
    onStage?.('validating')
    const trimmedContent = content.trim()
    if (discussionRequest) return normalizeConversationResponse(trimmedContent)
    const fencedJson = trimmedContent.match(/```(?:json)?\s*([\s\S]*?)\s*```/i)?.[1]
    return validateAIResponse(JSON.parse(fencedJson ?? trimmedContent) as unknown)
  } catch (error) {
    if (error instanceof InvalidAIResponseError) throw error
    throw new InvalidAIResponseError(
      error instanceof SyntaxError
        ? 'The provider response was not valid JSON.'
        : 'The provider response could not be parsed.'
    )
  }
}
