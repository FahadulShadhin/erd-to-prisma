import { afterEach, describe, expect, it, vi } from 'vitest'
import { AIProviderError } from '../src/ai/errors.js'
import { createOpenAIModelClient } from '../src/ai/openai-model-client.js'

const firstChunk = `data: ${JSON.stringify({
  id: 'chatcmpl-test',
  object: 'chat.completion.chunk',
  created: 0,
  model: 'test-model',
  choices: [{
    index: 0,
    delta: { content: 'hello' },
    finish_reason: null,
  }],
})}\n\n`

function stubStalledStream(): void {
  const encoder = new TextEncoder()
  vi.stubGlobal('fetch', vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(firstChunk))
        init?.signal?.addEventListener('abort', () => {
          controller.error(new DOMException('The operation was aborted.', 'AbortError'))
        }, { once: true })
      },
    })
    return new Response(body, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    })
  }))
}

const streamRequest = {
  model: 'test-model',
  messages: [{ role: 'user' as const, content: 'Hello' }],
  temperature: 0.2,
  max_tokens: 10,
  response_format: { type: 'text' as const },
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('createOpenAIModelClient', () => {
  it('aborts a stalled stream with a timeout provider error', async () => {
    stubStalledStream()
    const client = createOpenAIModelClient({
      apiKey: 'test-key',
      baseURL: 'http://localhost:1234/v1',
      timeoutMs: 25,
      maxRetries: 0,
    })
    const iterator = client.streamCompletion(streamRequest)[Symbol.asyncIterator]()

    const first = await iterator.next()
    expect(first.value?.choices[0]?.delta?.content).toBe('hello')
    let caught: unknown
    try {
      await iterator.next()
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(AIProviderError)
    expect(caught).toMatchObject({ status: 504 })
  })

  it('propagates an outer abort between streamed chunks', async () => {
    stubStalledStream()
    const client = createOpenAIModelClient({
      apiKey: 'test-key',
      baseURL: 'http://localhost:1234/v1',
      timeoutMs: 1_000,
      maxRetries: 0,
    })
    const abortController = new AbortController()
    const iterator = client.streamCompletion(streamRequest, abortController.signal)[Symbol.asyncIterator]()

    const first = await iterator.next()
    expect(first.value?.choices[0]?.delta?.content).toBe('hello')
    abortController.abort(new Error('Request cancelled'))
    await expect(iterator.next()).rejects.toThrow('Request cancelled')
  })

  it('reports rejected credentials clearly', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      JSON.stringify({ error: { message: 'invalid api key' } }),
      { status: 401, headers: { 'content-type': 'application/json' } },
    )))
    const client = createOpenAIModelClient({
      apiKey: 'test-key',
      baseURL: 'http://localhost:1234/v1',
      timeoutMs: 1_000,
      maxRetries: 0,
    })
    let caught: unknown
    try {
      for await (const _chunk of client.streamCompletion(streamRequest)) {
        void _chunk
      }
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(AIProviderError)
    expect(caught).toMatchObject({
      status: 502,
      message: 'The AI provider rejected the API credentials. Check the configured API key and endpoint.',
    })
  })
})
