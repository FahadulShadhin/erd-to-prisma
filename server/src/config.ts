import 'dotenv/config'
import { z } from 'zod'
import { DEFAULT_AI_BASE_URL, DEFAULT_AI_MODEL, resolveAIProviderConfig } from './ai/provider-config.js'

const originSchema = z
  .string()
  .url()
  .refine((value) => {
    const parsed = new URL(value)
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      parsed.origin === value.replace(/\/$/, '')
    )
  }, 'Must be an HTTP(S) origin without a path')
  .transform((value) => new URL(value).origin)
const aiBaseUrlSchema = z.string().url().refine((value) => {
  const parsed = new URL(value)
  return parsed.protocol === 'http:' || parsed.protocol === 'https:'
}, 'Must be an HTTP(S) URL')
const environmentSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  DATABASE_URL: z.string().min(1),
  SESSION_SECRET: z.string().min(32),
  GITHUB_CLIENT_ID: z.string().min(1),
  GITHUB_CLIENT_SECRET: z.string().min(1),
  APP_ORIGIN: originSchema,
  API_ORIGIN: originSchema,
  AI_BASE_URL: aiBaseUrlSchema.default(DEFAULT_AI_BASE_URL),
  AI_API_KEY: z.string().default(''),
  HUGGINGFACE_API_KEY: z.string().default(''),
  AI_MODEL: z.string().min(1).default(DEFAULT_AI_MODEL),
  AI_ENABLED: z.enum(['true', 'false']).default('true').transform((value) => value === 'true'),
})

const environment = environmentSchema.safeParse(process.env)

if (!environment.success) {
  const variableNames = [
    ...new Set(
      environment.error.issues.flatMap(({ path }) => (typeof path[0] === 'string' ? [path[0]] : [])),
    ),
  ]
  throw new Error(`Missing or invalid server environment variables: ${variableNames.join(', ')}`)
}

export const config = environment.data

export const aiProviderConfig = resolveAIProviderConfig({
  AI_BASE_URL: config.AI_BASE_URL,
  AI_API_KEY: config.AI_API_KEY,
  HUGGINGFACE_API_KEY: config.HUGGINGFACE_API_KEY,
  AI_MODEL: config.AI_MODEL,
  AI_ENABLED: String(config.AI_ENABLED),
})
