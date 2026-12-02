const apiBaseUrl = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/+$/, '')

export interface PrismaSchemaValidationResult {
  valid: boolean
  errors: string[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

async function getErrorMessage(response: Response): Promise<string> {
  try {
    const body: unknown = await response.json()
    if (isRecord(body) && typeof body.error === 'string') return body.error
  } catch {
    // Keep the generic message when the server does not return JSON.
  }
  return 'The Prisma schema could not be validated.'
}

export async function validatePrismaSchema(
  schema: string,
  signal?: AbortSignal,
): Promise<PrismaSchemaValidationResult> {
  const response = await fetch(`${apiBaseUrl}/api/ai/validate-schema`, {
    method: 'POST',
    credentials: 'include',
    signal,
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ schema }),
  })
  if (!response.ok) throw new Error(await getErrorMessage(response))

  const result: unknown = await response.json()
  if (
    !isRecord(result)
    || typeof result.valid !== 'boolean'
    || !Array.isArray(result.errors)
    || !result.errors.every((error) => typeof error === 'string')
  ) {
    throw new Error('The Prisma validation service returned an invalid response.')
  }
  return { valid: result.valid, errors: result.errors }
}
