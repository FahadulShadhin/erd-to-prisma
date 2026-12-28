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

export type AIProgressMode = 'conversation' | 'diagram'

export type AIStreamStage =
  | 'documentation_lookup'
  | 'current_diagram_check'
  | 'diagram_generation'
  | 'conversation_generation'
  | 'diagram_validation'
  | 'conversation_validation'
  | 'prisma_generation'
  | 'prisma_validation'
  | 'complete'

export type AIBackendStreamStage = Exclude<AIStreamStage, 'complete'>

export type AIToolEventStatus = 'started' | 'completed' | 'failed'

export interface AIToolEvent {
  id: number
  tool: string
  status: AIToolEventStatus
  iteration: number
  summary?: string
  durationMs?: number
}

export interface AIStreamProgressEvent {
  type: 'progress'
  stage: AIBackendStreamStage
  mode: AIProgressMode
  contentLength: number
  content: string
}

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
