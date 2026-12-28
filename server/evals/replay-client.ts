import type { AIGeneratedDiagram } from '../src/ai/validate.js'
import type {
  ModelClient,
  ModelStreamRequest,
  StreamedModelChunk,
} from '../src/ai/tool-loop.js'
import type { GoldenCase } from './types.js'

const CONTENT_CHUNK_SIZE = 160

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function parseReferenceTarget(goldenCase: GoldenCase): AIGeneratedDiagram {
  try {
    const parsed: unknown = JSON.parse(goldenCase.reference.content)
    if (
      isRecord(parsed)
      && Array.isArray(parsed.tables)
      && Array.isArray(parsed.relations)
      && Array.isArray(parsed.enums)
    ) {
      return {
        tables: parsed.tables as AIGeneratedDiagram['tables'],
        relations: parsed.relations as AIGeneratedDiagram['relations'],
        enums: parsed.enums as AIGeneratedDiagram['enums'],
      }
    }
  } catch {
    // Conversation references may be plain text or invalid JSON in fixtures.
  }
  return goldenCase.currentDiagram
}

function resolvePlaceholders(
  value: unknown,
  replacements: Record<string, unknown>,
): unknown {
  if (typeof value === 'string' && value.startsWith('$') && value in replacements) {
    return replacements[value]
  }
  if (Array.isArray(value)) {
    return value.map((item) => resolvePlaceholders(item, replacements))
  }
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, resolvePlaceholders(entry, replacements)]),
    )
  }
  return value
}

function splitText(text: string, chunkSize: number): string[] {
  if (text.length === 0) return ['']
  const chunks: string[] = []
  for (let offset = 0; offset < text.length; offset += chunkSize) {
    chunks.push(text.slice(offset, offset + chunkSize))
  }
  return chunks
}

export function createReplayModelClient(goldenCase: GoldenCase): ModelClient {
  let callCount = 0
  const targetDiagram = parseReferenceTarget(goldenCase)

  return {
    async *streamCompletion(
      request: ModelStreamRequest,
    ): AsyncIterable<StreamedModelChunk> {
      callCount += 1
      const hasTools = Boolean(request.tools && request.tools.length > 0)
      const toolsAllowed = hasTools && request.tool_choice !== 'none'
      const shouldReplayToolCalls = (
        callCount === 1
        && toolsAllowed
        && goldenCase.reference.toolCalls.length > 0
      )

      if (shouldReplayToolCalls) {
        const replacements: Record<string, unknown> = {
          $currentDiagram: goldenCase.currentDiagram,
          $targetDiagram: targetDiagram,
        }
        for (const [index, toolCall] of goldenCase.reference.toolCalls.entries()) {
          const resolvedArguments = resolvePlaceholders(toolCall.arguments, replacements)
          const serializedArguments = JSON.stringify(resolvedArguments ?? {})
          const argumentChunks = splitText(
            serializedArguments,
            Math.max(16, Math.ceil(serializedArguments.length / 3)),
          )
          yield {
            choices: [{
              delta: {
                tool_calls: [{
                  index,
                  id: `replay_call_${index}`,
                  type: 'function',
                  function: {
                    name: toolCall.name,
                    arguments: '',
                  },
                }],
              },
            }],
          }
          yield {
            choices: [{
              delta: {
                tool_calls: [{
                  index,
                  function: {
                    arguments: argumentChunks[0] ?? '',
                  },
                }],
              },
            }],
          }
          for (const fragment of argumentChunks.slice(1)) {
            yield {
              choices: [{
                delta: {
                  tool_calls: [{
                    index,
                    function: { arguments: fragment },
                  }],
                },
              }],
            }
          }
        }
        yield {
          choices: [{
            delta: {},
            finish_reason: 'tool_calls',
          }],
        }
        return
      }

      const contentChunks = splitText(goldenCase.reference.content, CONTENT_CHUNK_SIZE)
      for (const [index, chunk] of contentChunks.entries()) {
        yield {
          choices: [{
            delta: { content: chunk },
            ...(index === contentChunks.length - 1 ? { finish_reason: 'stop' } : {}),
          }],
        }
      }
      if (contentChunks.length === 0) {
        yield { choices: [{ delta: {}, finish_reason: 'stop' }] }
      }
    },
  }
}
