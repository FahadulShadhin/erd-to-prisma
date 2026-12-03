import { z } from 'zod'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const identifierSchema = z.string().min(1).max(64).regex(/^[A-Za-z][A-Za-z0-9_]*$/)
const scalarTypeNames = new Set([
  'String',
  'Int',
  'Float',
  'Boolean',
  'DateTime',
  'Json',
  'Bytes',
  'Int_autoinc',
  'String_cuid',
  'String_uuid',
])
const scalarTypeNamesLowercase = new Set([...scalarTypeNames].map((type) => type.toLowerCase()))

const fieldSchema = z.object({
  name: identifierSchema,
  type: identifierSchema,
  pk: z.boolean().default(false),
  fk: z.boolean().default(false),
  nullable: z.boolean().default(false),
  unique: z.boolean().default(false),
  index: z.boolean().optional(),
}).strict()

const tableSchema = z.object({
  name: identifierSchema,
  fields: z.array(fieldSchema).min(1).max(30),
}).strict()

const relationSchema = z.object({
  type: z.enum(['one-to-one', 'one-to-many']),
  from: identifierSchema,
  to: identifierSchema,
}).strict()

const enumSchema = z.object({
  name: identifierSchema,
  values: z.array(identifierSchema).min(1).max(30),
}).strict()

const diagramSchema = z.object({
  tables: z.array(tableSchema).max(20),
  relations: z.array(relationSchema).max(40).default([]),
  enums: z.array(enumSchema).max(15).default([]),
}).strict()

const conversationResponseSchema = z.object({
  intent: z.literal('conversation'),
  message: z.string().trim().min(1).max(4000),
  suggestions: z.array(z.string().trim().min(1).max(300)).max(8).default([]),
}).strict()

const diagramResponseSchema = diagramSchema.extend({
  intent: z.enum(['replace', 'update']),
  removeTables: z.array(z.string().trim().min(1).max(128)).max(100).default([]),
  message: z.string().trim().min(1).max(1200).default('Updated the diagram.'),
  explanationSteps: z.array(z.string().trim().min(1).max(240)).min(1).max(3),
}).strict()

const responseSchema = z.discriminatedUnion('intent', [
  conversationResponseSchema,
  diagramResponseSchema,
])

const conversationMessageSchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string().trim().min(1).max(4000),
}).strict()

export const aiConversationHistorySchema = z.array(conversationMessageSchema).max(12)

const contextFieldSchema = z.object({
  name: z.string().max(128),
  type: z.string().max(128),
  pk: z.boolean(),
  fk: z.boolean(),
  nullable: z.boolean(),
  unique: z.boolean(),
  index: z.boolean().optional(),
}).strict()

export const aiDiagramContextSchema = z.object({
  tables: z.array(z.object({
    name: z.string().max(128),
    fields: z.array(contextFieldSchema).max(100),
  }).strict()).max(100),
  relations: z.array(z.object({
    type: z.enum(['one-to-one', 'one-to-many']),
    from: z.string().max(128),
    to: z.string().max(128),
  }).strict()).max(300),
  enums: z.array(z.object({
    name: z.string().max(128),
    values: z.array(z.string().max(128)).max(100),
  }).strict()).max(100),
}).strict()

export type AIGeneratedDiagram = z.infer<typeof diagramSchema>
export type AIDiagramContext = z.infer<typeof aiDiagramContextSchema>
export interface AIQualityFinding {
  severity: 'error' | 'warning' | 'info'
  code: string
  message: string
}
export type AIConversationResult = z.infer<typeof conversationResponseSchema> & {
  qualityFindings?: AIQualityFinding[]
}
export type AIDiagramGenerationResult = {
  intent: z.infer<typeof diagramResponseSchema>['intent']
  diagram: AIGeneratedDiagram
  removeTables: string[]
  message: string
  explanationSteps: string[]
  qualityFindings?: AIQualityFinding[]
}
export type AIGenerationResult = AIConversationResult | AIDiagramGenerationResult
export type AIConversationMessage = z.infer<typeof conversationMessageSchema>

export class InvalidAIResponseError extends Error {
  constructor(readonly reason: string) {
    super('The AI model returned an invalid response.')
    this.name = 'InvalidAIResponseError'
  }
}

function trimExplanationSteps(value: unknown): unknown {
  if (!isRecord(value)) return value
  if (value.intent !== 'replace' && value.intent !== 'update') return value
  if (!Array.isArray(value.explanationSteps) || value.explanationSteps.length <= 3) return value
  return { ...value, explanationSteps: value.explanationSteps.slice(0, 3) }
}

export function validateAIResponse(value: unknown): AIGenerationResult {
  const parsed = responseSchema.safeParse(trimExplanationSteps(value))
  if (!parsed.success) {
    const issues = parsed.error.issues.map(({ path, message }) => `${path.join('.') || 'diagram'}: ${message}`)
    throw new InvalidAIResponseError(issues.join('; '))
  }

  if (parsed.data.intent === 'conversation') return parsed.data

  const { intent, removeTables, message, explanationSteps, ...diagram } = parsed.data
  if (diagram.tables.length === 0 && (intent === 'replace' || removeTables.length === 0)) {
    throw new InvalidAIResponseError('The result must contain tables unless it explicitly removes existing tables.')
  }
  const tableNames = new Set<string>()
  const enumNames = new Map<string, string>()
  const tableNamesByLowercase = new Set<string>()

  for (const table of diagram.tables) {
    const normalizedName = table.name.toLowerCase()
    if (tableNamesByLowercase.has(normalizedName)) {
      throw new InvalidAIResponseError('Duplicate table names.')
    }
    tableNamesByLowercase.add(normalizedName)
    tableNames.add(table.name)

    const fieldNames = new Set<string>()
    for (const field of table.fields) {
      const normalizedFieldName = field.name.toLowerCase()
      if (fieldNames.has(normalizedFieldName)) {
        throw new InvalidAIResponseError('Duplicate field names in a table.')
      }
      fieldNames.add(normalizedFieldName)
    }
  }

  for (const enumDefinition of diagram.enums) {
    const normalizedName = enumDefinition.name.toLowerCase()
    if (
      enumNames.has(normalizedName)
      || tableNamesByLowercase.has(normalizedName)
      || scalarTypeNamesLowercase.has(normalizedName)
    ) {
      throw new InvalidAIResponseError('Duplicate or reserved enum name.')
    }
    enumNames.set(normalizedName, enumDefinition.name)
    const values = new Set<string>()
    for (const value of enumDefinition.values) {
      if (values.has(value.toLowerCase())) {
        throw new InvalidAIResponseError('Duplicate values in an enum.')
      }
      values.add(value.toLowerCase())
    }
  }

  for (const table of diagram.tables) {
    for (const field of table.fields) {
      if (
        !scalarTypeNames.has(field.type)
        && !enumNames.has(field.type.toLowerCase())
      ) {
        throw new InvalidAIResponseError('Unsupported field type or undeclared enum reference.')
      }
    }
  }

  const relationPairs = new Set<string>()
  for (const relation of diagram.relations) {
    if (
      !tableNames.has(relation.from)
      || !tableNames.has(relation.to)
      || relation.from === relation.to
    ) {
      throw new InvalidAIResponseError('A relation refers to an unknown table or itself.')
    }
    const pair = [relation.from.toLowerCase(), relation.to.toLowerCase()].sort().join(':')
    if (relationPairs.has(pair)) {
      throw new InvalidAIResponseError('Duplicate relations between a table pair.')
    }
    relationPairs.add(pair)
  }

  const normalizedTables = diagram.tables.map((table) => {
    const fields = table.fields.map((field) => {
      const enumName = enumNames.get(field.type.toLowerCase())
      return enumName && !scalarTypeNames.has(field.type) ? { ...field, type: enumName } : field
    })
    const primaryKeyIndex = fields.findIndex((field) => field.pk)
    if (primaryKeyIndex === -1) {
      const idFieldIndex = fields.findIndex((field) => field.name.toLowerCase() === 'id')
      if (idFieldIndex === -1) {
        fields.unshift({
          name: 'id',
          type: 'Int_autoinc',
          pk: true,
          fk: false,
          nullable: false,
          unique: true,
        })
      } else {
        const idField = fields[idFieldIndex]
        if (idField) fields[idFieldIndex] = { ...idField, pk: true, nullable: false, unique: true }
      }
    } else {
      fields.forEach((field, index) => {
        if (field.pk) fields[index] = { ...field, pk: index === primaryKeyIndex, nullable: false, unique: true }
      })
    }
    return { ...table, fields }
  })

  return {
    intent,
    diagram: { ...diagram, tables: normalizedTables },
    removeTables,
    message,
    explanationSteps,
  }
}

export function normalizeConversationResponse(content: string): AIConversationResult {
  const trimmedContent = content.trim()
  if (!trimmedContent) throw new InvalidAIResponseError('The provider returned an empty response.')

  const fencedContent = trimmedContent.match(/```(?:json|markdown|text)?\s*([\s\S]*?)\s*```/i)?.[1]?.trim()
  let value: unknown
  try {
    value = JSON.parse(fencedContent ?? trimmedContent) as unknown
  } catch (error) {
    if (error instanceof SyntaxError) {
      return createConversationResponse(fencedContent ?? trimmedContent, [])
    }
    throw new InvalidAIResponseError('The provider response could not be parsed.')
  }

  try {
    const result = validateAIResponse(value)
    if (result.intent === 'conversation') return result
    return createConversationResponse(
      'Here are some considerations based on your diagram. I did not change it.',
      result.explanationSteps,
    )
  } catch (error) {
    if (!(error instanceof InvalidAIResponseError)) throw error
  }

  const record = isRecord(value) ? value : null
  const diagramIntent = record?.intent === 'replace' || record?.intent === 'update'
  const message = diagramIntent
    ? 'Here are some considerations based on your diagram. I did not change it.'
    : typeof record?.message === 'string'
      ? record.message
      : typeof record?.response === 'string'
        ? record.response
        : fencedContent ?? trimmedContent
  const sourceSuggestions = Array.isArray(record?.suggestions)
    ? record.suggestions
    : Array.isArray(record?.explanationSteps)
      ? record.explanationSteps
      : []
  const suggestions = sourceSuggestions
    .filter((suggestion): suggestion is string => (
      typeof suggestion === 'string' && suggestion.trim().length > 0 && suggestion.length <= 300
    ))
    .slice(0, 8)

  return createConversationResponse(message, suggestions)
}

function createConversationResponse(message: string, suggestions: string[]): AIConversationResult {
  const parsed = conversationResponseSchema.safeParse({
    intent: 'conversation',
    message,
    suggestions,
  })
  if (!parsed.success) {
    throw new InvalidAIResponseError('The provider returned a conversation response outside the allowed limits.')
  }
  return parsed.data
}
