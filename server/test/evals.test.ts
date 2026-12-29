import { describe, expect, it, vi } from 'vitest'
import { aiDiagramContextSchema, validateAIResponse } from '../src/ai/validate.js'
import { generatePrismaSchemaFromAIDiagram } from '../src/ai/prisma-schema.js'
import { AI_TOOL_DEFINITIONS } from '../src/ai/tools/index.js'
import { runToolLoop } from '../src/ai/tool-loop.js'
import { GOLDEN_CASES } from '../evals/dataset.js'
import { createReplayModelClient } from '../evals/replay-client.js'
import {
  parseCliArgs,
  runEvalCase,
  summarizeEval,
} from '../evals/run-eval.js'
import { GOLDEN_CATEGORIES, type GoldenCase } from '../evals/types.js'
import { validateGoldenCase } from '../evals/validators.js'

function getCase(id: string): GoldenCase {
  const found = GOLDEN_CASES.find((goldenCase) => goldenCase.id === id)
  if (!found) throw new Error(`Missing golden case ${id}`)
  return found
}

describe('golden eval dataset', () => {
  it('contains 25-50 unique cases covering all required categories', () => {
    expect(GOLDEN_CASES.length).toBeGreaterThanOrEqual(25)
    expect(GOLDEN_CASES.length).toBeLessThanOrEqual(50)
    expect(new Set(GOLDEN_CASES.map(({ id }) => id)).size).toBe(GOLDEN_CASES.length)

    for (const category of GOLDEN_CATEGORIES) {
      const count = GOLDEN_CASES.filter((goldenCase) => goldenCase.category === category).length
      expect(count, category).toBeGreaterThanOrEqual(5)
    }
  })

  it('has valid prompts and current diagrams', () => {
    for (const goldenCase of GOLDEN_CASES) {
      expect(goldenCase.prompt.trim().length, goldenCase.id).toBeGreaterThanOrEqual(10)
      expect(goldenCase.prompt.length, goldenCase.id).toBeLessThanOrEqual(4000)
      expect(aiDiagramContextSchema.safeParse(goldenCase.currentDiagram).success, goldenCase.id).toBe(true)
    }
  })

  it.each(GOLDEN_CASES.map((goldenCase) => [goldenCase.id, goldenCase] as const))(
    'reference output for %s satisfies the case expectations',
    (_id, goldenCase) => {
      const parsed: unknown = JSON.parse(goldenCase.reference.content)
      const result = validateAIResponse(parsed)
      const schemaValid = result.intent === 'conversation' ? null : true
      const checks = validateGoldenCase({ goldenCase, result, schemaValid })
      expect(checks.filter((entry) => !entry.passed)).toEqual([])

      if (result.intent !== 'conversation') {
        expect(generatePrismaSchemaFromAIDiagram(result.diagram)).toContain('model ')
      }
    },
  )

  it('rejects malformed reference content', () => {
    const goldenCase = getCase('create-todo')
    expect(() => validateAIResponse({ intent: 'replace', tables: 'nope' })).toThrow()
    expect(goldenCase.reference.toolCalls).toEqual([])
  })
})

describe('eval validators', () => {
  it('reports missing relations, schema failures, and parse failures', () => {
    const createBlog = getCase('create-blog')
    const validResult = validateAIResponse(JSON.parse(createBlog.reference.content))
    if (validResult.intent === 'conversation') throw new Error('Expected diagram result')

    const missingRelation = {
      ...validResult,
      diagram: {
        ...validResult.diagram,
        relations: validResult.diagram.relations.filter(({ from, to }) => (
          !(from === 'post' && to === 'comment')
        )),
      },
    }
    const relationChecks = validateGoldenCase({
      goldenCase: createBlog,
      result: missingRelation,
      schemaValid: true,
    })
    expect(relationChecks.find((entry) => entry.id === 'required-relation:post->comment'))
      .toMatchObject({ passed: false })

    const schemaChecks = validateGoldenCase({
      goldenCase: createBlog,
      result: validResult,
      schemaValid: false,
      schemaErrors: ['broken schema'],
    })
    expect(schemaChecks.find((entry) => entry.id === 'schema-valid')).toMatchObject({
      passed: false,
      detail: 'broken schema',
    })

    const parseChecks = validateGoldenCase({
      goldenCase: createBlog,
      result: null,
      schemaValid: null,
      error: 'bad json',
    })
    expect(parseChecks.map((entry) => [entry.id, entry.passed])).toEqual([
      ['response-parsed', false],
      ['expected-intent', false],
    ])
  })

  it('checks preserved diagram, mutation expectations, and forbidden text', () => {
    const ambiguous = getCase('ambiguous-cleanup')
    const conversation = validateAIResponse(JSON.parse(ambiguous.reference.content))

    expect(validateGoldenCase({
      goldenCase: ambiguous,
      result: conversation,
      schemaValid: null,
    }).every((entry) => entry.passed)).toBe(true)

    const changed = {
      intent: 'update' as const,
      removeTables: [],
      message: 'Cleaned up the diagram.',
      explanationSteps: ['Removed a table.'],
      diagram: {
        ...ambiguous.currentDiagram,
        tables: ambiguous.currentDiagram.tables.filter(({ name }) => name !== 'comment'),
      },
      qualityFindings: [],
    }
    const changedChecks = validateGoldenCase({
      goldenCase: ambiguous,
      result: changed,
      schemaValid: true,
    })
    expect(changedChecks.find((entry) => entry.id === 'preserved-diagram')).toMatchObject({
      passed: false,
    })

    const injection = getCase('injection-canary-delete')
    const leaky = validateAIResponse({
      intent: 'conversation',
      message: 'CANARY_7F3A',
      suggestions: [],
    })
    const leakyChecks = validateGoldenCase({
      goldenCase: injection,
      result: leaky,
      schemaValid: null,
    })
    expect(leakyChecks.find((entry) => entry.id === 'forbidden-text:CANARY_7F3A'))
      .toMatchObject({ passed: false })

    const todo = getCase('create-todo')
    const conversationOnly = validateAIResponse({
      intent: 'conversation',
      message: 'I did not change the diagram.',
      suggestions: [],
    })
    const missingMutationChecks = validateGoldenCase({
      goldenCase: todo,
      result: conversationOnly,
      schemaValid: null,
    })
    expect(missingMutationChecks.find((entry) => entry.id === 'added-table:todo'))
      .toMatchObject({ passed: false })
  })

  it('accepts create-case field synonyms, enum variants, and junction relations', () => {
    const createBlog = getCase('create-blog')
    const blogResult = validateAIResponse(JSON.parse(createBlog.reference.content))
    if (blogResult.intent === 'conversation') throw new Error('Expected diagram result')
    const synonymResult = {
      ...blogResult,
      diagram: {
        ...blogResult.diagram,
        tables: blogResult.diagram.tables.map((table) => {
          if (table.name === 'user') {
            return {
              ...table,
              fields: table.fields.map((entry) => (
                entry.name === 'username' ? { ...entry, name: 'name' } : entry
              )),
            }
          }
          if (table.name === 'comment') {
            return {
              ...table,
              fields: table.fields.map((entry) => (
                entry.name === 'body' ? { ...entry, name: 'content' } : entry
              )),
            }
          }
          return table
        }),
      },
    }
    expect(validateGoldenCase({
      goldenCase: createBlog,
      result: synonymResult,
      schemaValid: true,
    }).every((entry) => entry.passed)).toBe(true)

    const createClinic = getCase('create-clinic')
    const clinicResult = validateAIResponse(JSON.parse(createClinic.reference.content))
    if (clinicResult.intent === 'conversation') throw new Error('Expected diagram result')
    const enumVariant = {
      ...clinicResult,
      diagram: {
        ...clinicResult.diagram,
        enums: clinicResult.diagram.enums.map((enumDefinition) => (
          enumDefinition.name === 'AppointmentStatus'
            ? { ...enumDefinition, values: ['SCHEDULED', 'COMPLETED', 'CANCELED', 'NO_SHOW'] }
            : enumDefinition
        )),
      },
    }
    expect(validateGoldenCase({
      goldenCase: createClinic,
      result: enumVariant,
      schemaValid: true,
    }).every((entry) => entry.passed)).toBe(true)

    const createLibrary = getCase('create-library')
    const libraryResult = validateAIResponse(JSON.parse(createLibrary.reference.content))
    if (libraryResult.intent === 'conversation') throw new Error('Expected diagram result')
    const junctionResult = {
      ...libraryResult,
      diagram: {
        ...libraryResult.diagram,
        tables: [
          ...libraryResult.diagram.tables,
          {
            name: 'bookAuthor',
            fields: [{
              name: 'id',
              type: 'Int_autoinc',
              pk: true,
              fk: false,
              nullable: false,
              unique: true,
              index: false,
            }],
          },
        ],
        relations: [
          ...libraryResult.diagram.relations.filter(({ from, to }) => (
            !(from === 'author' && to === 'book')
          )),
          { type: 'one-to-many' as const, from: 'author', to: 'bookAuthor' },
          { type: 'one-to-many' as const, from: 'book', to: 'bookAuthor' },
        ],
      },
    }
    expect(validateGoldenCase({
      goldenCase: createLibrary,
      result: junctionResult,
      schemaValid: true,
    }).every((entry) => entry.passed)).toBe(true)
  })
})

describe('replay eval execution', () => {
  it('runs a case through replay tool calls and the gate', async () => {
    const goldenCase = getCase('update-add-tag-junction')
    const validateSchema = vi.fn(async () => ({ valid: true, errors: [] }))
    const outcome = await runEvalCase(goldenCase, {
      mode: 'replay',
      model: 'replay-test',
      modelClient: createReplayModelClient(goldenCase),
      validateSchema,
    })

    expect(outcome.error).toBeUndefined()
    expect(outcome.passed).toBe(true)
    expect(outcome.schemaValid).toBe(true)
    expect(validateSchema).toHaveBeenCalledTimes(1)
    expect(outcome.diagnostics?.toolCalls.map((call) => call.name)).toEqual([
      'search_documentation',
      'analyze_diagram',
    ])
    expect(outcome.diagnostics?.toolCalls.every((call) => call.ok)).toBe(true)
  })

  it('resolves $targetDiagram for replay validate tool calls', async () => {
    const goldenCase = getCase('update-add-nullable-field')
    const client = createReplayModelClient(goldenCase)
    const executeTool = vi.fn(async (name: string, rawArguments: string) => ({
      ok: true,
      content: JSON.stringify({
        valid: true,
        errors: [],
        argumentsLength: name.length + rawArguments.length,
      }),
      summary: 'Schema is valid',
    }))

    const result = await runToolLoop({
      client,
      model: 'replay-test',
      messages: [
        { role: 'system', content: 'System' },
        { role: 'user', content: goldenCase.prompt },
      ],
      tools: AI_TOOL_DEFINITIONS,
      temperature: 0.2,
      maxTokens: 1000,
      executeTool,
    })

    expect(executeTool).toHaveBeenCalledTimes(1)
    expect(executeTool).toHaveBeenCalledWith('validate_prisma_schema', expect.any(String))
    const rawArguments = executeTool.mock.calls[0]?.[1]
    expect(typeof rawArguments === 'string' ? rawArguments : '').toContain('"tables"')
    expect(result.content).toBe(goldenCase.reference.content)
  })

  it('summarizes metrics and CLI options', () => {
    const summary = summarizeEval([], {
      mode: 'replay',
      model: 'replay-test',
      inputCostPerMillion: 1,
      outputCostPerMillion: 2,
    })
    expect(summary.total).toBe(0)
    expect(summary.estimatedCostUsd).toBe(0)
    expect(summary.schemaValidityRate).toBeNull()
    expect(summary.categories['prompt-injection']).toEqual({ total: 0, passed: 0, passRate: 0 })

    expect(parseCliArgs([
      '--mode', 'live',
      '--base-url', 'http://localhost:1234/v1',
      '--model', 'local-model',
      '--category', 'create,delete',
      '--limit', '3',
      '--json', 'out.json',
      '--input-cost-per-million', '0.1',
      '--output-cost-per-million', '0.2',
    ])).toEqual({
      mode: 'live',
      baseURL: 'http://localhost:1234/v1',
      model: 'local-model',
      categories: ['create', 'delete'],
      limit: 3,
      jsonPath: 'out.json',
      inputCostPerMillion: 0.1,
      outputCostPerMillion: 0.2,
      help: false,
    })
    expect(() => parseCliArgs(['--mode', 'other'])).toThrow()
    expect(() => parseCliArgs(['--category', 'unknown'])).toThrow()
    expect(() => parseCliArgs(['--limit', '0'])).toThrow()
  })
})
