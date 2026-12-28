import { aiProviderConfig } from '../config.js'
import { AIProviderError } from './errors.js'
import { generateAIGeneration } from './generation-core.js'
import { createOpenAIModelClient } from './openai-model-client.js'
import type { AIProgressMode, AIStreamStage, AIToolEvent } from './types.js'
import type {
  AIConversationMessage,
  AIDiagramContext,
  AIGenerationResult,
} from './validate.js'

export { AIGateError, AIProviderError, ToolsUnsupportedError } from './errors.js'
export type { AIProgressMode, AIStreamStage, AIToolEvent } from './types.js'

export async function generateAIResponse(
  prompt: string,
  currentDiagram: AIDiagramContext,
  history: AIConversationMessage[] = [],
  signal?: AbortSignal,
  onStage?: (stage: AIStreamStage, mode: AIProgressMode) => void,
  onProgress?: (stage: AIStreamStage, mode: AIProgressMode, contentLength: number, content: string) => void,
  onToolEvent?: (event: AIToolEvent) => void,
): Promise<AIGenerationResult> {
  if (!aiProviderConfig.enabled) {
    throw new AIProviderError('AI generation is not configured.', 503)
  }

  const modelClient = createOpenAIModelClient({
    apiKey: aiProviderConfig.apiKey,
    baseURL: aiProviderConfig.baseURL,
  })
  const { result } = await generateAIGeneration({
    prompt,
    currentDiagram,
    history,
    model: aiProviderConfig.model,
    modelClient,
    signal,
    onStage,
    onProgress,
    onToolEvent,
  })
  return result
}
