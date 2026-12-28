import { describe, expect, it, vi } from 'vitest'
import {
  runToolLoop,
  type ModelClient,
  type ModelStreamRequest,
  type StreamedModelChunk,
  type ToolLoopEvent,
} from '../src/ai/tool-loop.js'
import {
  contentChunk,
  createSequenceClient,
  toolCallChunk,
  usageChunk,
} from './ai-test-helpers.js'

const baseMessages: ModelStreamRequest['messages'] = [
  { role: 'system', content: 'System rules' },
  { role: 'user', content: 'Update the diagram' },
]

const testTools: NonNullable<ModelStreamRequest['tools']> = [{
  type: 'function',
  function: {
    name: 'lookup',
    description: 'Look something up',
    parameters: { type: 'object', properties: {} },
  },
}]

describe('runToolLoop', () => {
  it('assembles streamed tool calls, executes them, and returns the final content', async () => {
    const { client, requests } = createSequenceClient([
      [
        toolCallChunk([{
          index: 0,
          id: 'call_1',
          type: 'function',
          function: { name: 'lookup', arguments: '{"que' },
        }]),
        toolCallChunk([{
          index: 0,
          function: { name: 'lookup', arguments: 'ry":"prisma"}' },
        }], 'tool_calls'),
        usageChunk({ prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 }),
      ],
      [
        contentChunk('Final ', 'stop'),
        contentChunk('answer'),
        usageChunk({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }),
      ],
    ])
    const executeTool = vi.fn(async () => ({
      ok: true,
      content: '{"results":[{"title":"Prisma relations"}]}',
      summary: '1 result',
    }))
    const events: ToolLoopEvent[] = []
    const contentUpdates: string[] = []

    const result = await runToolLoop({
      client,
      model: 'test-model',
      messages: baseMessages,
      tools: testTools,
      temperature: 0.2,
      maxTokens: 500,
      executeTool,
      onToolEvent: (event) => events.push(event),
      onContentDelta: (content) => contentUpdates.push(content),
    })

    expect(executeTool).toHaveBeenCalledWith('lookup', '{"query":"prisma"}')
    expect(requests).toHaveLength(2)
    expect(requests[0]?.tool_choice).toBe('auto')
    expect(requests[0]?.tools).toEqual(testTools)
    expect(requests[1]?.tool_choice).toBe('auto')
    const secondMessages = requests[1]?.messages ?? []
    expect(secondMessages.at(-2)).toMatchObject({
      role: 'assistant',
      tool_calls: [{
        id: 'call_1',
        type: 'function',
        function: { name: 'lookup', arguments: '{"query":"prisma"}' },
      }],
    })
    expect(secondMessages.at(-1)).toEqual({
      role: 'tool',
      tool_call_id: 'call_1',
      content: '{"results":[{"title":"Prisma relations"}]}',
    })

    expect(result.content).toBe('Final answer')
    expect(result.iterations).toBe(2)
    expect(result.toolCalls).toEqual([
      { name: 'lookup', ok: true, durationMs: expect.any(Number), iteration: 0 },
    ])
    expect(result.usage).toEqual({
      promptTokens: 13,
      completionTokens: 7,
      totalTokens: 20,
      estimated: false,
    })
    expect(events).toEqual([
      { id: 1, tool: 'lookup', phase: 'started', iteration: 0 },
      {
        id: 1,
        tool: 'lookup',
        phase: 'completed',
        ok: true,
        iteration: 0,
        summary: '1 result',
        durationMs: expect.any(Number),
      },
    ])
    expect(contentUpdates).toEqual(['Final ', 'Final answer'])
  })

  it('forces a final no-tools call after the tool round budget is reached', async () => {
    const { client, requests } = createSequenceClient([
      [
        toolCallChunk([{
          index: 0,
          id: 'call_1',
          type: 'function',
          function: { name: 'lookup', arguments: '{}' },
        }], 'tool_calls'),
      ],
      [contentChunk('Done', 'stop')],
    ])
    const executeTool = vi.fn(async () => ({ ok: true, content: '{}', summary: 'ok' }))

    const result = await runToolLoop({
      client,
      model: 'test-model',
      messages: baseMessages,
      tools: testTools,
      temperature: 0.2,
      maxTokens: 500,
      maxToolRounds: 1,
      executeTool,
    })

    expect(requests).toHaveLength(2)
    expect(requests[0]?.tool_choice).toBe('auto')
    expect(requests[1]?.tool_choice).toBe('none')
    expect(requests[1]?.tools).toEqual(testTools)
    expect(executeTool).toHaveBeenCalledTimes(1)
    expect(result.content).toBe('Done')
    expect(result.iterations).toBe(2)
  })

  it('enforces the total tool call budget and reports skipped calls to the model', async () => {
    const { client, requests } = createSequenceClient([
      [
        toolCallChunk([
          {
            index: 0,
            id: 'call_1',
            type: 'function',
            function: { name: 'lookup', arguments: '{"id":1}' },
          },
          {
            index: 1,
            id: 'call_2',
            type: 'function',
            function: { name: 'lookup', arguments: '{"id":2}' },
          },
        ], 'tool_calls'),
      ],
      [contentChunk('Done', 'stop')],
    ])
    const executeTool = vi.fn(async () => ({ ok: true, content: '{}', summary: 'ok' }))

    const result = await runToolLoop({
      client,
      model: 'test-model',
      messages: baseMessages,
      tools: testTools,
      temperature: 0.2,
      maxTokens: 500,
      maxToolCalls: 1,
      executeTool,
    })

    expect(executeTool).toHaveBeenCalledTimes(1)
    expect(requests).toHaveLength(2)
    expect(requests[1]?.tool_choice).toBe('none')
    const toolMessages = (requests[1]?.messages ?? []).filter((message) => message.role === 'tool')
    expect(toolMessages).toHaveLength(2)
    expect(toolMessages[1]).toMatchObject({ tool_call_id: 'call_2' })
    expect(toolMessages[1]?.content).toContain('budget exhausted')
    expect(result.toolCalls).toHaveLength(1)
  })

  it('turns a timed-out or throwing tool into a failure result without aborting the loop', async () => {
    const { client } = createSequenceClient([
      [
        toolCallChunk([
          {
            index: 0,
            id: 'call_timeout',
            type: 'function',
            function: { name: 'slow', arguments: '{}' },
          },
          {
            index: 1,
            id: 'call_throw',
            type: 'function',
            function: { name: 'broken', arguments: '{}' },
          },
        ], 'tool_calls'),
      ],
      [contentChunk('Recovered', 'stop')],
    ])
    const executeTool = vi.fn(async (name: string) => {
      if (name === 'slow') return await new Promise<never>(() => {})
      throw new Error('tool boom')
    })
    const events: ToolLoopEvent[] = []

    const result = await runToolLoop({
      client,
      model: 'test-model',
      messages: baseMessages,
      tools: testTools,
      temperature: 0.2,
      maxTokens: 500,
      toolTimeoutMs: 20,
      executeTool,
      onToolEvent: (event) => events.push(event),
    })

    expect(result.content).toBe('Recovered')
    expect(result.toolCalls).toHaveLength(2)
    expect(result.toolCalls.map((call) => call.ok)).toEqual([false, false])
    expect(events.filter((event) => event.phase === 'completed')).toEqual([
      expect.objectContaining({ tool: 'slow', ok: false }),
      expect.objectContaining({ tool: 'broken', ok: false }),
    ])
  })

  it('estimates token usage when the provider does not report usage', async () => {
    const { client } = createSequenceClient([
      [contentChunk('A short answer without provider usage.', 'stop')],
    ])

    const result = await runToolLoop({
      client,
      model: 'test-model',
      messages: baseMessages,
      tools: testTools,
      temperature: 0.2,
      maxTokens: 500,
      executeTool: async () => ({ ok: true, content: '{}', summary: 'ok' }),
    })

    expect(result.usage.estimated).toBe(true)
    expect(result.usage.promptTokens).toBeGreaterThan(0)
    expect(result.usage.completionTokens).toBeGreaterThan(0)
    expect(result.usage.totalTokens).toBe(
      result.usage.promptTokens + result.usage.completionTokens,
    )
  })

  it('does not expose tools when none are provided and rejects an aborted run', async () => {
    const client: ModelClient = {
      async *streamCompletion(): AsyncIterable<StreamedModelChunk> {
        yield contentChunk('Plain answer', 'stop')
      },
    }

    const result = await runToolLoop({
      client,
      model: 'test-model',
      messages: baseMessages,
      tools: [],
      temperature: 0.2,
      maxTokens: 500,
      executeTool: async () => ({ ok: true, content: '{}', summary: 'ok' }),
    })
    expect(result.content).toBe('Plain answer')
    expect(result.iterations).toBe(1)

    const controller = new AbortController()
    controller.abort(new Error('Request cancelled'))
    await expect(runToolLoop({
      client,
      model: 'test-model',
      messages: baseMessages,
      tools: testTools,
      temperature: 0.2,
      maxTokens: 500,
      signal: controller.signal,
      executeTool: async () => ({ ok: true, content: '{}', summary: 'ok' }),
    })).rejects.toThrow('Request cancelled')
  })
})
