import type { ChatCompletionFunctionTool } from 'openai/resources/chat/completions'
import { z } from 'zod'
import { analyzeDiagram } from '../capabilities/analyze-diagram.js'
import { findRelevantDocumentation } from '../capabilities/documentation.js'
import { validatePrismaSchema } from '../capabilities/validate-prisma-schema.js'
import { generatePrismaSchemaFromAIDiagram } from '../prisma-schema.js'
import { aiDiagramContextSchema, type AIDiagramContext } from '../validate.js'

export const AI_TOOL_NAMES = [
  'analyze_diagram',
  'search_documentation',
  'validate_prisma_schema',
] as const

export type AIToolName = (typeof AI_TOOL_NAMES)[number]

const diagramJsonSchema = {
  type: 'object',
  description: 'A logical ERD with tables, relations, and enums.',
  properties: {
    tables: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          fields: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                type: { type: 'string' },
                pk: { type: 'boolean' },
                fk: { type: 'boolean' },
                nullable: { type: 'boolean' },
                unique: { type: 'boolean' },
                index: { type: 'boolean' },
              },
              required: ['name', 'type', 'pk', 'fk', 'nullable', 'unique'],
            },
          },
        },
        required: ['name', 'fields'],
      },
    },
    relations: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          type: { type: 'string', enum: ['one-to-one', 'one-to-many'] },
          from: { type: 'string' },
          to: { type: 'string' },
        },
        required: ['type', 'from', 'to'],
      },
    },
    enums: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          values: { type: 'array', items: { type: 'string' } },
        },
        required: ['name', 'values'],
      },
    },
  },
  required: ['tables', 'relations', 'enums'],
} as const

export const AI_TOOL_DEFINITIONS: ChatCompletionFunctionTool[] = [
  {
    type: 'function',
    function: {
      name: 'analyze_diagram',
      description:
        'Run deterministic quality checks on an ERD and return findings. Omit the diagram argument to analyze the current diagram. Use before finalizing a non-trivial diagram.',
      parameters: {
        type: 'object',
        properties: {
          diagram: diagramJsonSchema,
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_documentation',
      description:
        'Search curated Prisma, PostgreSQL, and database-design documentation summaries. Returns up to three concise summaries without URLs.',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'A short description of the design question or topic.',
          },
        },
        required: ['query'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'validate_prisma_schema',
      description:
        'Validate a Prisma schema with the real `prisma validate` CLI. Provide either a complete schema string or a logical diagram object that the server renders with the app Prisma generator first.',
      parameters: {
        type: 'object',
        properties: {
          schema: {
            type: 'string',
            description: 'A complete Prisma schema to validate directly.',
          },
          diagram: diagramJsonSchema,
        },
        additionalProperties: false,
      },
    },
  },
]

const analyzeArgumentsSchema = z.object({
  diagram: aiDiagramContextSchema.optional(),
}).strict()

const searchArgumentsSchema = z.object({
  query: z.string().trim().min(1).max(500),
}).strict()

const validateSchemaArgumentsSchema = z.object({
  schema: z.string().trim().min(1).max(50_000).optional(),
  diagram: aiDiagramContextSchema.optional(),
}).strict().refine(
  (value) => Boolean(value.schema || value.diagram),
  { message: 'Provide either a schema or a diagram.' },
)

export interface AIToolContext {
  currentDiagram: AIDiagramContext
}

export interface AIToolExecutionResult {
  ok: boolean
  content: string
  summary: string
}

function errorResult(error: string): AIToolExecutionResult {
  return {
    ok: false,
    content: JSON.stringify({ error }),
    summary: error,
  }
}

function parseArguments(rawArguments: string): { ok: true; value: unknown } | { ok: false; error: string } {
  try {
    const parsed: unknown = JSON.parse(rawArguments || '{}')
    return { ok: true, value: parsed }
  } catch {
    return { ok: false, error: 'Tool arguments were not valid JSON.' }
  }
}

function formatIssues(error: z.ZodError): string {
  return error.issues
    .slice(0, 3)
    .map((issue) => `${issue.path.join('.') || 'arguments'}: ${issue.message}`)
    .join('; ')
}

function truncateSummary(value: string, maxLength = 200): string {
  return value.length <= maxLength ? value : `${value.slice(0, maxLength - 1)}…`
}

function isKnownToolName(name: string): name is AIToolName {
  return (AI_TOOL_NAMES as readonly string[]).includes(name)
}

export async function executeAITool(
  name: string,
  rawArguments: string,
  context: AIToolContext,
): Promise<AIToolExecutionResult> {
  if (!isKnownToolName(name)) {
    return errorResult(`Unknown tool "${name.slice(0, 64)}".`)
  }

  const parsedArguments = parseArguments(rawArguments)
  if (!parsedArguments.ok) return errorResult(parsedArguments.error)

  try {
    if (name === 'analyze_diagram') {
      const parsed = analyzeArgumentsSchema.safeParse(parsedArguments.value)
      if (!parsed.success) return errorResult(`Invalid analyze_diagram arguments: ${formatIssues(parsed.error)}`)
      const findings = analyzeDiagram(parsed.data.diagram ?? context.currentDiagram)
      return {
        ok: true,
        content: JSON.stringify({ findings }),
        summary: `${findings.length} finding${findings.length === 1 ? '' : 's'}`,
      }
    }

    if (name === 'search_documentation') {
      const parsed = searchArgumentsSchema.safeParse(parsedArguments.value)
      if (!parsed.success) return errorResult(`Invalid search_documentation arguments: ${formatIssues(parsed.error)}`)
      const results = findRelevantDocumentation(parsed.data.query)
      return {
        ok: true,
        content: JSON.stringify({ results }),
        summary: truncateSummary(results.map(({ title }) => title).join(', ') || 'No matches'),
      }
    }

    const parsed = validateSchemaArgumentsSchema.safeParse(parsedArguments.value)
    if (!parsed.success) return errorResult(`Invalid validate_prisma_schema arguments: ${formatIssues(parsed.error)}`)

    const schema = parsed.data.schema
      ?? generatePrismaSchemaFromAIDiagram(parsed.data.diagram as AIDiagramContext)
    try {
      const validation = await validatePrismaSchema(schema)
      return {
        ok: validation.valid,
        content: JSON.stringify(validation),
        summary: validation.valid
          ? 'Schema is valid'
          : `${validation.errors.length} validation error${validation.errors.length === 1 ? '' : 's'}`,
      }
    } catch (error) {
      console.error('Prisma validation tool failed:', error instanceof Error ? error.name : 'UnknownError')
      return {
        ok: false,
        content: JSON.stringify({
          valid: false,
          errors: ['Prisma schema validation is temporarily unavailable.'],
        }),
        summary: 'Validation unavailable',
      }
    }
  } catch (error) {
    console.error('AI tool execution failed:', error instanceof Error ? error.name : 'UnknownError')
    return errorResult('Tool execution failed.')
  }
}
