import { z } from 'zod'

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

const responseSchema = diagramSchema.extend({
  intent: z.enum(['replace', 'update']),
  removeTables: z.array(z.string().trim().min(1).max(128)).max(100).default([]),
  message: z.string().trim().min(1).max(1200).default('Updated the diagram.'),
  explanationSteps: z.array(z.string().trim().min(1).max(240)).min(1).max(3),
}).strict()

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
export type AIGenerationResult = {
  intent: z.infer<typeof responseSchema>['intent']
  diagram: AIGeneratedDiagram
  removeTables: string[]
  message: string
  explanationSteps: string[]
}
export type AIConversationMessage = z.infer<typeof conversationMessageSchema>

export class InvalidAIOutputError extends Error {
  constructor(readonly reason: string) {
    super('The AI model returned an invalid diagram.')
    this.name = 'InvalidAIOutputError'
  }
}

export function validateAIGenerationResult(value: unknown): AIGenerationResult {
  const parsed = responseSchema.safeParse(value)
  if (!parsed.success) {
    const issues = parsed.error.issues.map(({ path, message }) => `${path.join('.') || 'diagram'}: ${message}`)
    throw new InvalidAIOutputError(issues.join('; '))
  }

  const { intent, removeTables, message, explanationSteps, ...diagram } = parsed.data
  if (diagram.tables.length === 0 && (intent === 'replace' || removeTables.length === 0)) {
    throw new InvalidAIOutputError('The result must contain tables unless it explicitly removes existing tables.')
  }
  const tableNames = new Set<string>()
  const enumNames = new Map<string, string>()
  const tableNamesByLowercase = new Set<string>()

  for (const table of diagram.tables) {
    const normalizedName = table.name.toLowerCase()
    if (tableNamesByLowercase.has(normalizedName)) {
      throw new InvalidAIOutputError('Duplicate table names.')
    }
    tableNamesByLowercase.add(normalizedName)
    tableNames.add(table.name)

    const fieldNames = new Set<string>()
    for (const field of table.fields) {
      const normalizedFieldName = field.name.toLowerCase()
      if (fieldNames.has(normalizedFieldName)) {
        throw new InvalidAIOutputError('Duplicate field names in a table.')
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
      throw new InvalidAIOutputError('Duplicate or reserved enum name.')
    }
    enumNames.set(normalizedName, enumDefinition.name)
    const values = new Set<string>()
    for (const value of enumDefinition.values) {
      if (values.has(value.toLowerCase())) {
        throw new InvalidAIOutputError('Duplicate values in an enum.')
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
        throw new InvalidAIOutputError('Unsupported field type or undeclared enum reference.')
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
      throw new InvalidAIOutputError('A relation refers to an unknown table or itself.')
    }
    const pair = [relation.from.toLowerCase(), relation.to.toLowerCase()].sort().join(':')
    if (relationPairs.has(pair)) {
      throw new InvalidAIOutputError('Duplicate relations between a table pair.')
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
