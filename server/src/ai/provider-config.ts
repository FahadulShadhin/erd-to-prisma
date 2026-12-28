export const DEFAULT_AI_BASE_URL = 'https://router.huggingface.co/v1'
export const DEFAULT_AI_MODEL = 'openai/gpt-oss-20b:cheapest'

export interface AIProviderConfig {
  enabled: boolean
  apiKey: string
  baseURL: string
  model: string
}

export interface AIProviderEnvironment {
  AI_BASE_URL?: string
  AI_API_KEY?: string
  HUGGINGFACE_API_KEY?: string
  AI_MODEL?: string
  AI_ENABLED?: string
}

export function resolveAIProviderConfig(environment: AIProviderEnvironment): AIProviderConfig {
  const baseURL = environment.AI_BASE_URL?.trim() || DEFAULT_AI_BASE_URL
  const explicitApiKey = environment.AI_API_KEY?.trim() ?? ''
  const huggingFaceApiKey = environment.HUGGINGFACE_API_KEY?.trim() ?? ''
  const apiKey = explicitApiKey || (baseURL === DEFAULT_AI_BASE_URL ? huggingFaceApiKey : '')
  const model = environment.AI_MODEL?.trim() || DEFAULT_AI_MODEL
  const enabled = environment.AI_ENABLED !== 'false' && apiKey.length > 0

  return { enabled, apiKey, baseURL, model }
}
