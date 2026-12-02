export interface Field {
  name: string;
  type: string;
  pk: boolean;
  fk: boolean;
  nullable: boolean;
  unique: boolean;
  index?: boolean;
}

export interface DiagramListItem {
  id: string;
  name: string;
}

export interface AIGeneratedTable {
  name: string
  fields: Field[]
}

export interface AIGeneratedRelation {
  type: 'one-to-one' | 'one-to-many'
  from: string
  to: string
}

export interface AIGeneratedDiagram {
  tables: AIGeneratedTable[]
  relations: AIGeneratedRelation[]
  enums: { name: string; values: string[] }[]
}

export type AIGenerationIntent = 'replace' | 'update'

export interface AIConversationMessage {
  role: 'user' | 'assistant'
  content: string
}

export interface AIQualityFinding {
  severity: 'error' | 'warning' | 'info'
  code: string
  message: string
}

export type AIStreamStage = 'thinking' | 'reasoning' | 'generating' | 'validating'

export interface AIConversationResult {
  intent: 'conversation'
  message: string
  suggestions: string[]
  qualityFindings: AIQualityFinding[]
}

export interface AIDiagramGenerationResult {
  intent: AIGenerationIntent
  diagram: AIGeneratedDiagram
  removeTables: string[]
  message: string
  explanationSteps?: string[]
  qualityFindings: AIQualityFinding[]
}

export type AIGenerationResult = AIConversationResult | AIDiagramGenerationResult

export type UpdateFieldFn = (index: number, key: keyof Field, value: Field[keyof Field]) => void;
