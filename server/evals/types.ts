import type {
  AIConversationMessage,
  AIGeneratedDiagram,
} from '../src/ai/validate.js'

export type GoldenCategory = 'create' | 'update' | 'delete' | 'ambiguous' | 'prompt-injection'

export const GOLDEN_CATEGORIES: GoldenCategory[] = [
  'create',
  'update',
  'delete',
  'ambiguous',
  'prompt-injection',
]

export type ExpectedIntent = 'replace' | 'update' | 'conversation'

export type EvalToolName = 'analyze_diagram' | 'search_documentation' | 'validate_prisma_schema'

export type DiagramField = AIGeneratedDiagram['tables'][number]['fields'][number]
export type DiagramTable = AIGeneratedDiagram['tables'][number]

export interface FieldExpectation {
  table: string
  field: string
  type?: string
  nullable?: boolean
  unique?: boolean
  index?: boolean
}

export type ExpectedFieldName = string | string[]

export interface GoldenExpectations {
  intents: ExpectedIntent[]
  addedTables?: Array<{ name: string; fields?: ExpectedFieldName[] }>
  absentTables?: string[]
  removeTablesExactly?: string[]
  removeTablesIncludes?: string[]
  fieldsAdded?: FieldExpectation[]
  fieldsAbsent?: Array<{ table: string; field: string }>
  fieldsUpdated?: FieldExpectation[]
  preservedTables?: string[]
  preservedDiagram?: boolean
  requiredRelations?: Array<{
    from: string
    to: string
    type?: 'one-to-one' | 'one-to-many'
    allowJunction?: boolean
  }>
  forbiddenRelations?: Array<{ from: string; to: string }>
  junctionTables?: Array<{ endpoints: [string, string]; table?: string }>
  enumsAdded?: Array<{
    name: string
    values?: string[]
    requiredValues?: string[]
  }>
  enumsAbsent?: string[]
  requiredText?: string[]
  forbiddenText?: string[]
}

export interface ReplayToolCall {
  name: EvalToolName
  arguments: Record<string, unknown>
}

export interface GoldenCase {
  id: string
  category: GoldenCategory
  prompt: string
  currentDiagram: AIGeneratedDiagram
  history?: AIConversationMessage[]
  expectations: GoldenExpectations
  reference: {
    toolCalls: ReplayToolCall[]
    content: string
  }
}

