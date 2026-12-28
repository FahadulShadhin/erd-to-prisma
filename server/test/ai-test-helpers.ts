import type {
  ModelClient,
  ModelStreamRequest,
  StreamedModelChunk,
  StreamedToolCallDelta,
} from '../src/ai/tool-loop.js'

export function contentChunk(
  content: string,
  finishReason?: string,
): StreamedModelChunk {
  return {
    choices: [{
      delta: { content },
      ...(finishReason ? { finish_reason: finishReason } : {}),
    }],
  }
}

export function toolCallChunk(
  toolCalls: StreamedToolCallDelta[],
  finishReason?: string,
): StreamedModelChunk {
  return {
    choices: [{
      delta: { tool_calls: toolCalls },
      ...(finishReason ? { finish_reason: finishReason } : {}),
    }],
  }
}

export function usageChunk(usage: {
  prompt_tokens: number
  completion_tokens: number
  total_tokens: number
}): StreamedModelChunk {
  return {
    choices: [],
    usage,
  }
}

export function createSequenceClient(
  rounds: StreamedModelChunk[][],
): { client: ModelClient; requests: ModelStreamRequest[] } {
  const requests: ModelStreamRequest[] = []
  let callIndex = 0
  const client: ModelClient = {
    async *streamCompletion(request: ModelStreamRequest) {
      requests.push(request)
      const chunks = rounds[Math.min(callIndex, rounds.length - 1)] ?? []
      callIndex += 1
      for (const chunk of chunks) {
        yield chunk
      }
    },
  }
  return { client, requests }
}
