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

export type AIProgressMode = 'conversation' | 'diagram'

export type AIToolEventStatus = 'started' | 'completed' | 'failed'

export interface AIToolEvent {
  id: number
  tool: string
  status: AIToolEventStatus
  iteration: number
  summary?: string
  durationMs?: number
}

export interface TokenUsageSummary {
  promptTokens: number
  completionTokens: number
  totalTokens: number
  estimated: boolean
}

export interface AIToolCallDiagnostic {
  name: string
  ok: boolean
  durationMs: number
  iteration: number
}

export interface AIGateDiagnostic {
  valid: boolean
  errorCount: number
}

export interface AIGenerationDiagnostics {
  mode: AIProgressMode
  fallback: boolean
  iterations: number
  toolCalls: AIToolCallDiagnostic[]
  usage: TokenUsageSummary
  latencyMs: number
  toolLatencyMs: number
  gate?: AIGateDiagnostic
}
