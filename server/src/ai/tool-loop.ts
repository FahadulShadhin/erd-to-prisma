import type {
  ChatCompletionMessageParam,
  ChatCompletionTool,
} from 'openai/resources/chat/completions'
import type {
  AIToolCallDiagnostic,
  TokenUsageSummary,
} from './types.js'

export interface StreamedToolCallDelta {
  index: number
  id?: string
  type?: string
  function?: {
    name?: string
    arguments?: string
  }
}

export interface StreamedModelChunk {
  choices: Array<{
    delta?: {
      content?: string | null
      tool_calls?: StreamedToolCallDelta[]
    }
    finish_reason?: string | null
  }>
  usage?: {
    prompt_tokens?: number
    completion_tokens?: number
    total_tokens?: number
  } | null
}

export interface ModelStreamRequest {
  model: string
  messages: ChatCompletionMessageParam[]
  tools?: ChatCompletionTool[]
  tool_choice?: 'auto' | 'none'
  temperature: number
  max_tokens: number
  response_format: { type: 'text' }
}

export interface ModelClient {
  streamCompletion(
    request: ModelStreamRequest,
    signal?: AbortSignal,
  ): AsyncIterable<StreamedModelChunk>
}

export interface ToolExecutorResult {
  ok: boolean
  content: string
  summary: string
}

export interface ToolLoopEvent {
  id: number
  tool: string
  phase: 'started' | 'completed'
  ok?: boolean
  iteration: number
  summary?: string
  durationMs?: number
}

export interface ToolLoopOptions {
  client: ModelClient
  model: string
  messages: ChatCompletionMessageParam[]
  tools: ChatCompletionTool[]
  temperature: number
  maxTokens: number
  maxToolRounds?: number
  maxToolCalls?: number
  toolTimeoutMs?: number
  signal?: AbortSignal
  executeTool: (name: string, rawArguments: string) => Promise<ToolExecutorResult>
  onContentDelta?: (roundContent: string) => void
  onToolEvent?: (event: ToolLoopEvent) => void
}

export interface ToolLoopResult {
  content: string
  iterations: number
  toolCalls: AIToolCallDiagnostic[]
  usage: TokenUsageSummary
  durationMs: number
  toolDurationMs: number
}

export const DEFAULT_MAX_TOOL_ROUNDS = 3
export const DEFAULT_MAX_TOOL_CALLS = 8
export const DEFAULT_TOOL_TIMEOUT_MS = 25_000

interface AssembledToolCall {
  index: number
  id: string
  name: string
  arguments: string
}

interface RoundResult {
  content: string
  toolCalls: AssembledToolCall[]
  finishReason: string | null
  usage: {
    promptTokens: number
    completionTokens: number
    totalTokens: number
    reported: boolean
  }
}

function estimateTokens(text: string): number {
  if (!text) return 0
  return Math.max(1, Math.ceil(text.length / 4))
}

function emptyUsage(): TokenUsageSummary {
  return { promptTokens: 0, completionTokens: 0, totalTokens: 0, estimated: false }
}

function addUsage(target: TokenUsageSummary, addition: TokenUsageSummary): void {
  target.promptTokens += addition.promptTokens
  target.completionTokens += addition.completionTokens
  target.totalTokens += addition.totalTokens
  target.estimated = target.estimated || addition.estimated
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new Error('The request was aborted.')
  }
}

async function withTimeout<T>(operation: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Tool execution timed out.')), timeoutMs)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

function estimateRoundUsage(request: ModelStreamRequest, round: RoundResult): TokenUsageSummary {
  const promptEstimate = estimateTokens(JSON.stringify(request.messages))
    + (request.tools && request.tools.length > 0 ? estimateTokens(JSON.stringify(request.tools)) : 0)
  const completionText = round.content + round.toolCalls
    .map((call) => `${call.name}${call.arguments}`)
    .join('')
  const completionEstimate = estimateTokens(completionText)

  if (round.usage.reported) {
    const promptTokens = round.usage.promptTokens || promptEstimate
    const completionTokens = round.usage.completionTokens || completionEstimate
    const totalTokens = round.usage.totalTokens || promptTokens + completionTokens
    return {
      promptTokens,
      completionTokens,
      totalTokens,
      estimated: !(round.usage.promptTokens && round.usage.completionTokens),
    }
  }

  return {
    promptTokens: promptEstimate,
    completionTokens: completionEstimate,
    totalTokens: promptEstimate + completionEstimate,
    estimated: true,
  }
}

export async function runToolLoop(options: ToolLoopOptions): Promise<ToolLoopResult> {
  const maxToolRounds = options.maxToolRounds ?? DEFAULT_MAX_TOOL_ROUNDS
  const maxToolCalls = options.maxToolCalls ?? DEFAULT_MAX_TOOL_CALLS
  const toolTimeoutMs = options.toolTimeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS
  const startedAt = Date.now()
  const messages: ChatCompletionMessageParam[] = [...options.messages]
  const tools = options.tools
  const hasTools = tools.length > 0
  const toolCalls: AIToolCallDiagnostic[] = []
  const usage = emptyUsage()
  let iterations = 0
  let toolCallsUsed = 0
  let toolDurationMs = 0
  let nextToolEventId = 0
  let content = ''

  for (let roundIndex = 0; roundIndex <= maxToolRounds; roundIndex += 1) {
    throwIfAborted(options.signal)

    const toolsAllowed = hasTools && roundIndex < maxToolRounds && toolCallsUsed < maxToolCalls
    const request: ModelStreamRequest = {
      model: options.model,
      messages: [...messages],
      temperature: options.temperature,
      max_tokens: options.maxTokens,
      response_format: { type: 'text' },
      ...(hasTools
        ? {
            tools,
            tool_choice: toolsAllowed ? ('auto' as const) : ('none' as const),
          }
        : {}),
    }

    const round = await streamRound(options.client, request, options.signal, (roundContent) => {
      options.onContentDelta?.(roundContent)
    })
    iterations += 1
    content = round.content
    addUsage(usage, estimateRoundUsage(request, round))

    if (round.toolCalls.length === 0) break
    if (!toolsAllowed) break

    const normalizedCalls = round.toolCalls.map((call, index) => ({
      ...call,
      id: call.id || `call_${roundIndex}_${index}`,
      name: call.name.trim() || 'unknown_tool',
      arguments: call.arguments || '{}',
    }))

    messages.push({
      role: 'assistant',
      content: round.content.length > 0 ? round.content : null,
      tool_calls: normalizedCalls.map((call) => ({
        id: call.id,
        type: 'function' as const,
        function: {
          name: call.name,
          arguments: call.arguments,
        },
      })),
    })

    for (const call of normalizedCalls) {
      if (toolCallsUsed >= maxToolCalls) {
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: JSON.stringify({ error: 'Tool call budget exhausted for this request.' }),
        })
        continue
      }

      toolCallsUsed += 1
      nextToolEventId += 1
      const eventId = nextToolEventId
      options.onToolEvent?.({
        id: eventId,
        tool: call.name,
        phase: 'started',
        iteration: roundIndex,
      })

      const toolStartedAt = Date.now()
      let result: ToolExecutorResult
      try {
        result = await withTimeout(
          options.executeTool(call.name, call.arguments),
          toolTimeoutMs,
        )
      } catch {
        result = {
          ok: false,
          content: JSON.stringify({ error: 'Tool execution timed out or failed.' }),
          summary: 'Tool execution failed',
        }
      }
      const durationMs = Date.now() - toolStartedAt
      toolDurationMs += durationMs
      toolCalls.push({
        name: call.name,
        ok: result.ok,
        durationMs,
        iteration: roundIndex,
      })
      options.onToolEvent?.({
        id: eventId,
        tool: call.name,
        phase: 'completed',
        ok: result.ok,
        iteration: roundIndex,
        summary: result.summary,
        durationMs,
      })
      messages.push({
        role: 'tool',
        tool_call_id: call.id,
        content: result.content,
      })
    }
  }

  return {
    content,
    iterations,
    toolCalls,
    usage,
    durationMs: Date.now() - startedAt,
    toolDurationMs,
  }
}

async function streamRound(
  client: ModelClient,
  request: ModelStreamRequest,
  signal: AbortSignal | undefined,
  onContentDelta: (content: string) => void,
): Promise<RoundResult> {
  const toolCallMap = new Map<number, AssembledToolCall>()
  let content = ''
  let finishReason: string | null = null
  const usage: RoundResult['usage'] = {
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    reported: false,
  }

  for await (const chunk of client.streamCompletion(request, signal)) {
    if (chunk.usage) {
      usage.reported = true
      usage.promptTokens = chunk.usage.prompt_tokens ?? usage.promptTokens
      usage.completionTokens = chunk.usage.completion_tokens ?? usage.completionTokens
      usage.totalTokens = chunk.usage.total_tokens ?? usage.totalTokens
    }

    const choice = chunk.choices[0]
    if (!choice) continue

    const contentDelta = choice.delta?.content
    if (typeof contentDelta === 'string' && contentDelta.length > 0) {
      content += contentDelta
      onContentDelta(content)
    }

    const toolCallDeltas = choice.delta?.tool_calls
    if (Array.isArray(toolCallDeltas)) {
      for (const delta of toolCallDeltas) {
        const index = typeof delta.index === 'number' ? delta.index : toolCallMap.size
        const existing = toolCallMap.get(index) ?? { index, id: '', name: '', arguments: '' }
        if (delta.id) existing.id = delta.id
        const namePart = delta.function?.name
        if (namePart && !existing.name.endsWith(namePart)) existing.name += namePart
        const argumentsPart = delta.function?.arguments
        if (argumentsPart) existing.arguments += argumentsPart
        toolCallMap.set(index, existing)
      }
    }

    if (choice.finish_reason) finishReason = choice.finish_reason
  }

  return {
    content,
    toolCalls: [...toolCallMap.values()].sort((left, right) => left.index - right.index),
    finishReason,
    usage,
  }
}
