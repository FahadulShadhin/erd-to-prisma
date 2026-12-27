import { execFile } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const require = createRequire(import.meta.url)
const prismaCliPath = require.resolve('prisma/build/index.js')
const validationTimeoutMs = 15_000
const validationAttempts = 2

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export interface PrismaSchemaValidationResult {
  valid: boolean
  errors: string[]
}

function isExecutionFailure(error: unknown): boolean {
  if (!isRecord(error)) return true
  if (error.killed === true) return true
  if (typeof error.signal === 'string' && error.signal.length > 0) return true
  // Prisma exits with a numeric code for schema validation errors. Spawn
  // failures and timeouts use string or null codes and must not be reported
  // as invalid schemas.
  return typeof error.code !== 'number'
}

function commandOutput(error: unknown): string {
  if (!isRecord(error)) return ''
  return [error.stderr, error.stdout]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .join('\n')
}

async function runPrismaValidate(schemaPath: string, temporaryDirectory: string): Promise<void> {
  let lastError: unknown
  for (let attempt = 1; attempt <= validationAttempts; attempt += 1) {
    try {
      await execFileAsync(process.execPath, [prismaCliPath, 'validate', '--schema', schemaPath], {
        cwd: temporaryDirectory,
        timeout: validationTimeoutMs,
        maxBuffer: 256 * 1024,
        env: {
          ...process.env,
          CHECKPOINT_DISABLE: '1',
          PRISMA_HIDE_UPDATE_MESSAGE: '1',
          DATABASE_URL: 'postgresql://validation:validation@127.0.0.1:5432/validation?schema=public',
          FORCE_COLOR: '0',
          NO_COLOR: '1',
        },
      })
      return
    } catch (error) {
      if (!isExecutionFailure(error)) throw error
      lastError = error
    }
  }
  throw lastError
}

export async function validatePrismaSchema(
  schema: string,
): Promise<PrismaSchemaValidationResult> {
  const temporaryDirectory = await mkdtemp(join(tmpdir(), 'erd-to-prisma-validate-'))
  const schemaPath = join(temporaryDirectory, 'schema.prisma')

  try {
    await writeFile(schemaPath, schema, { encoding: 'utf8', flag: 'wx' })
    try {
      await runPrismaValidate(schemaPath, temporaryDirectory)
      return { valid: true, errors: [] }
    } catch (error) {
      if (isExecutionFailure(error)) throw error

      const sanitizedOutput = commandOutput(error)
        .replaceAll(temporaryDirectory, '<temporary-schema>')
        .trim()
        .slice(0, 4000)
      return {
        valid: false,
        errors: [sanitizedOutput || 'Prisma schema validation failed.'],
      }
    }
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true })
  }
}
