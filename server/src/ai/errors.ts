import type { AIGenerationDiagnostics } from './types.js'
import type { AIDiagramGenerationResult } from './validate.js'

export class AIProviderError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = 'AIProviderError'
    this.status = status
  }
}

export class ToolsUnsupportedError extends Error {
  constructor() {
    super('The configured AI provider does not support tool calling.')
    this.name = 'ToolsUnsupportedError'
  }
}

export class AIGateError extends Error {
  readonly errors: string[]
  readonly result: AIDiagramGenerationResult
  readonly diagnostics?: AIGenerationDiagnostics

  constructor(
    result: AIDiagramGenerationResult,
    errors: string[],
    diagnostics?: AIGenerationDiagnostics,
  ) {
    super('The generated Prisma schema did not validate, so the diagram was not applied.')
    this.name = 'AIGateError'
    this.result = result
    this.errors = errors
    this.diagnostics = diagnostics
  }
}
