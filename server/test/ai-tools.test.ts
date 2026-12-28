import { describe, expect, it } from 'vitest'
import {
  AI_TOOL_DEFINITIONS,
  AI_TOOL_NAMES,
  executeAITool,
  type AIToolContext,
} from '../src/ai/tools/index.js'
import type { AIDiagramContext } from '../src/ai/validate.js'

const baseDiagram: AIDiagramContext = {
  tables: [{
    name: 'user',
    fields: [{
      name: 'id',
      type: 'Int_autoinc',
      pk: true,
      fk: false,
      nullable: false,
      unique: true,
    }],
  }],
  relations: [],
  enums: [],
}

const context: AIToolContext = { currentDiagram: baseDiagram }

const validPrismaSchema = `generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

model User {
  id Int @id @default(autoincrement())
}
`

function parseContent(content: string): Record<string, unknown> {
  return JSON.parse(content) as Record<string, unknown>
}

describe('AI tool definitions', () => {
  it('exposes the three bounded tools with strict argument schemas', () => {
    expect(AI_TOOL_NAMES).toEqual([
      'analyze_diagram',
      'search_documentation',
      'validate_prisma_schema',
    ])
    expect(AI_TOOL_DEFINITIONS.map((tool) => tool.function.name)).toEqual([...AI_TOOL_NAMES])
    for (const tool of AI_TOOL_DEFINITIONS) {
      expect(tool.function.parameters).toMatchObject({
        type: 'object',
        additionalProperties: false,
      })
    }
  })
})

describe('executeAITool', () => {
  it('analyzes the current diagram or an explicitly supplied diagram', async () => {
    const missingPkContext: AIToolContext = {
      currentDiagram: {
        ...baseDiagram,
        tables: [{
          name: 'user',
          fields: [{
            name: 'id',
            type: 'String',
            pk: false,
            fk: false,
            nullable: false,
            unique: false,
          }],
        }],
      },
    }

    const currentResult = await executeAITool('analyze_diagram', '{}', missingPkContext)
    expect(currentResult.ok).toBe(true)
    const currentContent = parseContent(currentResult.content)
    expect(currentContent.findings).toEqual([
      expect.objectContaining({ code: 'missing-primary-key' }),
    ])

    const explicitResult = await executeAITool(
      'analyze_diagram',
      JSON.stringify({ diagram: baseDiagram }),
      missingPkContext,
    )
    expect(explicitResult.ok).toBe(true)
    expect(parseContent(explicitResult.content).findings).toEqual([])
    expect(explicitResult.summary).toBe('0 findings')
  })

  it('searches documentation without exposing source URLs', async () => {
    const result = await executeAITool(
      'search_documentation',
      JSON.stringify({ query: 'many to many junction table relations' }),
      context,
    )

    expect(result.ok).toBe(true)
    const content = parseContent(result.content)
    const results = content.results as Array<Record<string, unknown>>
    expect(results.length).toBeGreaterThan(0)
    expect(results[0]).toHaveProperty('title')
    expect(results[0]).toHaveProperty('summary')
    expect(JSON.stringify(content)).not.toContain('http')
  })

  it('validates a schema string with the real Prisma validator', async () => {
    const valid = await executeAITool(
      'validate_prisma_schema',
      JSON.stringify({ schema: validPrismaSchema }),
      context,
    )
    expect(valid.ok).toBe(true)
    expect(parseContent(valid.content)).toEqual({ valid: true, errors: [] })

    const invalid = await executeAITool(
      'validate_prisma_schema',
      JSON.stringify({ schema: validPrismaSchema.replace('@id', '@broken') }),
      context,
    )
    expect(invalid.ok).toBe(false)
    const invalidContent = parseContent(invalid.content) as {
      valid: boolean
      errors: string[]
    }
    expect(invalidContent.valid).toBe(false)
    expect(invalidContent.errors.length).toBeGreaterThan(0)
  })

  it('renders and validates a logical diagram when no schema string is provided', async () => {
    const result = await executeAITool(
      'validate_prisma_schema',
      JSON.stringify({ diagram: baseDiagram }),
      context,
    )

    expect(result.ok).toBe(true)
    expect(parseContent(result.content)).toEqual({ valid: true, errors: [] })
  })

  it('returns structured tool errors instead of throwing for invalid calls', async () => {
    const invalidJson = await executeAITool('analyze_diagram', '{bad', context)
    expect(invalidJson.ok).toBe(false)
    expect(JSON.parse(invalidJson.content)).toEqual({
      error: 'Tool arguments were not valid JSON.',
    })

    const unknown = await executeAITool('drop_database', '{}', context)
    expect(unknown.ok).toBe(false)
    expect(JSON.stringify(unknown.content)).toContain('Unknown tool')

    const invalidSearch = await executeAITool('search_documentation', '{"query":"   "}', context)
    expect(invalidSearch.ok).toBe(false)
    expect(parseContent(invalidSearch.content).error).toContain('Invalid search_documentation')

    const extraArg = await executeAITool(
      'search_documentation',
      JSON.stringify({ query: 'relations', extra: true }),
      context,
    )
    expect(extraArg.ok).toBe(false)

    const missingArguments = await executeAITool('validate_prisma_schema', '{}', context)
    expect(missingArguments.ok).toBe(false)
    expect(parseContent(missingArguments.content).error).toContain('Provide either a schema or a diagram')

    const invalidDiagram = await executeAITool(
      'validate_prisma_schema',
      JSON.stringify({ diagram: { tables: 'nope' } }),
      context,
    )
    expect(invalidDiagram.ok).toBe(false)
    expect(parseContent(invalidDiagram.content).error).toContain('Invalid validate_prisma_schema')
  })
})
