import OpenAI, { APIError } from 'openai'
import { AIProviderError, ToolsUnsupportedError } from './errors.js'
import type {
  ModelClient,
  ModelStreamRequest,
  StreamedModelChunk,
} from './tool-loop.js'

function stringifyProviderError(error: APIError): string {
  const body = error.error
  if (typeof body === 'string') return body
  try {
    return JSON.stringify(body ?? '')
  } catch {
    return ''
  }
}

function isToolsUnsupportedError(error: unknown): boolean {
  if (!(error instanceof APIError)) return false
  if (error.status !== 400 && error.status !== 404 && error.status !== 422) return false
  const message = `${error.message} ${stringifyProviderError(error)}`.toLowerCase()
  const mentionsTools = /\btools?\b|\btool_calls?\b|function calling|function_call/.test(message)
  const mentionsUnsupported = /unsupported|not supported|unrecognized|unknown|invalid|does not support|not allowed|no endpoints? found/.test(message)
  return mentionsTools && mentionsUnsupported
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && (
    error.name === 'AbortError'
    || error.name === 'APIUserAbortError'
    || error.message === 'Request was aborted.'
  )
}

export interface OpenAIModelClientOptions {
  apiKey: string
  baseURL: string
  timeoutMs?: number
  maxRetries?: number
}

export function createOpenAIModelClient(options: OpenAIModelClientOptions): ModelClient {
  const client = new OpenAI({
    apiKey: options.apiKey,
    baseURL: options.baseURL,
    timeout: options.timeoutMs ?? 60_000,
    maxRetries: options.maxRetries ?? 1,
  })

  return {
    async *streamCompletion(
      request: ModelStreamRequest,
      signal?: AbortSignal,
    ): AsyncIterable<StreamedModelChunk> {
      try {
        const stream = await client.chat.completions.create({
          model: request.model,
          messages: request.messages,
          ...(request.tools && request.tools.length > 0
            ? { tools: request.tools }
            : {}),
          ...(request.tool_choice ? { tool_choice: request.tool_choice } : {}),
          response_format: request.response_format,
          temperature: request.temperature,
          max_tokens: request.max_tokens,
          stream: true,
        }, { signal })

        for await (const chunk of stream) {
          yield chunk as StreamedModelChunk
        }
      } catch (error) {
        if (isAbortError(error) || signal?.aborted) throw error
        if (isToolsUnsupportedError(error)) throw new ToolsUnsupportedError()
        if (error instanceof APIError) {
          if (error.status === 429) {
            throw new AIProviderError(
              'The AI provider is busy or its available credits are exhausted. Try again later.',
              503,
            )
          }
          throw new AIProviderError('The AI provider could not complete the request. Try again later.', 502)
        }
        throw new AIProviderError('The AI provider could not complete the request. Try again later.', 502)
      }
    },
  }
}
