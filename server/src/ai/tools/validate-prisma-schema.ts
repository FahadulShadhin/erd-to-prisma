import { execFile } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const require = createRequire(import.meta.url)
const prismaCliPath = require.resolve('prisma/build/index.js')

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export interface PrismaSchemaValidationResult {
  valid: boolean
  errors: string[]
}

function commandOutput(error: unknown): { code: unknown; output: string } {
  if (!isRecord(error)) return { code: undefined, output: '' }
  const output = [error.stderr, error.stdout]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .join('\n')
  return { code: error.code, output }
}

export async function validatePrismaSchema(
  schema: string,
): Promise<PrismaSchemaValidationResult> {
  const temporaryDirectory = await mkdtemp(join(tmpdir(), 'erd-to-prisma-validate-'))
  const schemaPath = join(temporaryDirectory, 'schema.prisma')

  try {
    await writeFile(schemaPath, schema, { encoding: 'utf8', flag: 'wx' })
    try {
      await execFileAsync(process.execPath, [prismaCliPath, 'validate', '--schema', schemaPath], {
        cwd: temporaryDirectory,
        timeout: 15_000,
        maxBuffer: 256 * 1024,
        env: {
          ...process.env,
          DATABASE_URL: 'postgresql://validation:validation@127.0.0.1:5432/validation?schema=public',
          FORCE_COLOR: '0',
          NO_COLOR: '1',
        },
      })
      return { valid: true, errors: [] }
    } catch (error) {
      const { code, output } = commandOutput(error)
      if (code === 'ENOENT' || code === 'ETIMEDOUT') throw error

      const sanitizedOutput = output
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
