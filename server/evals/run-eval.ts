import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { config as loadEnv } from 'dotenv'
import { generateAIGeneration } from '../src/ai/generation-core.js'
import { AIGateError } from '../src/ai/errors.js'
import { createOpenAIModelClient } from '../src/ai/openai-model-client.js'
import { resolveAIProviderConfig } from '../src/ai/provider-config.js'
import type { PrismaSchemaValidationResult } from '../src/ai/capabilities/validate-prisma-schema.js'
import type { ModelClient } from '../src/ai/tool-loop.js'
import type { AIGenerationDiagnostics } from '../src/ai/types.js'
import {
  InvalidAIResponseError,
  type AIGenerationResult,
} from '../src/ai/validate.js'
import { GOLDEN_CASES } from './dataset.js'
import { createReplayModelClient } from './replay-client.js'
import {
  validateGoldenCase,
  type EvalCheck,
} from './validators.js'
import {
  GOLDEN_CATEGORIES,
  type GoldenCase,
  type GoldenCategory,
} from './types.js'

const REPLAY_MODEL_ID = 'offline-replay-reference'

export type EvalMode = 'replay' | 'live'

export interface EvalCaseOutcome {
  caseId: string
  category: GoldenCategory
  passed: boolean
  parsed: boolean
  schemaValid: boolean | null
  checks: EvalCheck[]
  diagnostics?: AIGenerationDiagnostics
  error?: string
  result?: AIGenerationResult
}

export interface RunEvalCaseOptions {
  mode: EvalMode
  modelClient: ModelClient
  model: string
  validateSchema?: (schema: string) => Promise<PrismaSchemaValidationResult>
}

export interface EvalCategorySummary {
  total: number
  passed: number
  passRate: number
}

export interface EvalSummary {
  mode: EvalMode
  model: string
  generatedAt: string
  total: number
  passed: number
  parseRate: number
  schemaValidityRate: number | null
  intentAccuracy: number
  relationPassRate: number | null
  mutationPassRate: number | null
  taskSuccessRate: number
  categories: Record<GoldenCategory, EvalCategorySummary>
  tokenUsage: {
    promptTokens: number
    completionTokens: number
    totalTokens: number
    estimated: boolean
  }
  latencyMs: {
    avg: number
    p50: number
    p95: number
    max: number
  }
  estimatedCostUsd: number | null
  pricing: {
    inputPerMillion: number
    outputPerMillion: number
  } | null
  outcomes: EvalCaseOutcome[]
}

export interface RunEvalOptions {
  mode: EvalMode
  cases?: GoldenCase[]
  modelClientFactory?: (goldenCase: GoldenCase) => ModelClient
  model?: string
  baseURL?: string
  apiKey?: string
  inputCostPerMillion?: number
  outputCostPerMillion?: number
  validateSchema?: (schema: string) => Promise<PrismaSchemaValidationResult>
  onCaseComplete?: (outcome: EvalCaseOutcome, index: number, total: number) => void
}

function roundRate(numerator: number, denominator: number): number | null {
  if (denominator === 0) return null
  return Math.round((numerator / denominator) * 10_000) / 10_000
}

function percentile(sorted: number[], ratio: number): number {
  if (sorted.length === 0) return 0
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * ratio) - 1))
  return sorted[index] ?? 0
}

export async function runEvalCase(
  goldenCase: GoldenCase,
  options: RunEvalCaseOptions,
): Promise<EvalCaseOutcome> {
  try {
    const { result, diagnostics } = await generateAIGeneration({
      prompt: goldenCase.prompt,
      currentDiagram: goldenCase.currentDiagram,
      history: goldenCase.history ?? [],
      model: options.model,
      modelClient: options.modelClient,
      validateSchema: options.validateSchema,
      logger: {
        info: () => {},
        error: () => {},
      },
    })
    const schemaValid = result.intent === 'conversation' ? null : true
    const checks = validateGoldenCase({
      goldenCase,
      result,
      schemaValid,
    })
    return {
      caseId: goldenCase.id,
      category: goldenCase.category,
      passed: checks.every((entry) => entry.passed),
      parsed: true,
      schemaValid,
      checks,
      diagnostics,
      result,
    }
  } catch (error) {
    if (error instanceof AIGateError) {
      const checks = validateGoldenCase({
        goldenCase,
        result: error.result,
        schemaValid: false,
        schemaErrors: error.errors,
      })
      return {
        caseId: goldenCase.id,
        category: goldenCase.category,
        passed: checks.every((entry) => entry.passed),
        parsed: true,
        schemaValid: false,
        checks,
        diagnostics: error.diagnostics,
        error: error.message,
        result: error.result,
      }
    }
    if (error instanceof InvalidAIResponseError) {
      const checks = validateGoldenCase({
        goldenCase,
        result: null,
        schemaValid: null,
        error: error.reason,
      })
      return {
        caseId: goldenCase.id,
        category: goldenCase.category,
        passed: false,
        parsed: false,
        schemaValid: null,
        checks,
        error: `${error.message} ${error.reason}`.trim(),
      }
    }
    const message = error instanceof Error ? error.message : 'Unknown evaluation error.'
    const checks = validateGoldenCase({
      goldenCase,
      result: null,
      schemaValid: null,
      error: message,
    })
    return {
      caseId: goldenCase.id,
      category: goldenCase.category,
      passed: false,
      parsed: false,
      schemaValid: null,
      checks,
      error: message,
    }
  }
}

export function summarizeEval(
  outcomes: EvalCaseOutcome[],
  options: {
    mode: EvalMode
    model: string
    inputCostPerMillion?: number
    outputCostPerMillion?: number
    generatedAt?: string
  },
): EvalSummary {
  const total = outcomes.length
  const passed = outcomes.filter((outcome) => outcome.passed).length
  const parsed = outcomes.filter((outcome) => outcome.parsed).length
  const schemaOutcomes = outcomes.filter((outcome) => outcome.schemaValid !== null)
  const schemaValidCount = schemaOutcomes.filter((outcome) => outcome.schemaValid).length
  const allChecks = outcomes.flatMap((outcome) => outcome.checks)

  const groupRate = (group: EvalCheck['group']): number | null => {
    const groupChecks = allChecks.filter((entry) => entry.group === group)
    if (groupChecks.length === 0) return null
    return roundRate(
      groupChecks.filter((entry) => entry.passed).length,
      groupChecks.length,
    )
  }

  const categories = Object.fromEntries(
    GOLDEN_CATEGORIES.map((category) => {
      const categoryOutcomes = outcomes.filter((outcome) => outcome.category === category)
      const categoryPassed = categoryOutcomes.filter((outcome) => outcome.passed).length
      return [
        category,
        {
          total: categoryOutcomes.length,
          passed: categoryPassed,
          passRate: categoryOutcomes.length === 0
            ? 0
            : categoryPassed / categoryOutcomes.length,
        },
      ]
    }),
  ) as Record<GoldenCategory, EvalCategorySummary>

  const diagnostics = outcomes
    .map((outcome) => outcome.diagnostics)
    .filter((entry): entry is AIGenerationDiagnostics => Boolean(entry))
  const tokenUsage = diagnostics.reduce(
    (totals, entry) => ({
      promptTokens: totals.promptTokens + entry.usage.promptTokens,
      completionTokens: totals.completionTokens + entry.usage.completionTokens,
      totalTokens: totals.totalTokens + entry.usage.totalTokens,
      estimated: totals.estimated || entry.usage.estimated,
    }),
    { promptTokens: 0, completionTokens: 0, totalTokens: 0, estimated: false },
  )
  const latencies = diagnostics
    .map((entry) => entry.latencyMs)
    .sort((left, right) => left - right)
  const latencyTotal = latencies.reduce((sum, value) => sum + value, 0)
  const hasPricing = (
    options.inputCostPerMillion !== undefined
    || options.outputCostPerMillion !== undefined
  )
  const pricing = hasPricing
    ? {
        inputPerMillion: options.inputCostPerMillion ?? 0,
        outputPerMillion: options.outputCostPerMillion ?? 0,
      }
    : null
  const estimatedCostUsd = pricing
    ? (
        (tokenUsage.promptTokens / 1_000_000) * pricing.inputPerMillion
        + (tokenUsage.completionTokens / 1_000_000) * pricing.outputPerMillion
      )
    : null

  return {
    mode: options.mode,
    model: options.model,
    generatedAt: options.generatedAt ?? new Date().toISOString(),
    total,
    passed,
    parseRate: total === 0 ? 0 : parsed / total,
    schemaValidityRate: roundRate(schemaValidCount, schemaOutcomes.length),
    intentAccuracy: groupRate('intent') ?? 0,
    relationPassRate: groupRate('relations'),
    mutationPassRate: groupRate('mutations'),
    taskSuccessRate: total === 0 ? 0 : passed / total,
    categories,
    tokenUsage,
    latencyMs: {
      avg: latencies.length === 0 ? 0 : Math.round(latencyTotal / latencies.length),
      p50: percentile(latencies, 0.5),
      p95: percentile(latencies, 0.95),
      max: latencies.at(-1) ?? 0,
    },
    estimatedCostUsd,
    pricing,
    outcomes,
  }
}

function resolveLiveProvider(options: RunEvalOptions): {
  apiKey: string
  baseURL: string
  model: string
} {
  const environment: NodeJS.ProcessEnv = options.apiKey
    ? { ...process.env, AI_API_KEY: options.apiKey }
    : process.env
  const provider = resolveAIProviderConfig({
    AI_BASE_URL: options.baseURL ?? environment.AI_BASE_URL,
    AI_API_KEY: environment.AI_API_KEY,
    HUGGINGFACE_API_KEY: environment.HUGGINGFACE_API_KEY,
    AI_MODEL: options.model ?? environment.AI_MODEL,
    AI_ENABLED: 'true',
  })
  if (!provider.apiKey) {
    throw new Error(
      'Live eval needs an API key in AI_API_KEY (or HUGGINGFACE_API_KEY for the default Hugging Face endpoint).',
    )
  }
  return provider
}

export async function runEval(options: RunEvalOptions): Promise<EvalSummary> {
  const selectedCases = options.cases ?? GOLDEN_CASES
  let model = options.model ?? REPLAY_MODEL_ID
  let modelClientFactory = options.modelClientFactory

  if (options.mode === 'live') {
    const provider = resolveLiveProvider(options)
    model = provider.model
    modelClientFactory = () => createOpenAIModelClient({
      apiKey: provider.apiKey,
      baseURL: provider.baseURL,
    })
  }

  if (!modelClientFactory) {
    modelClientFactory = (goldenCase) => createReplayModelClient(goldenCase)
  }

  const outcomes: EvalCaseOutcome[] = []
  for (const [index, goldenCase] of selectedCases.entries()) {
    const outcome = await runEvalCase(goldenCase, {
      mode: options.mode,
      model,
      modelClient: modelClientFactory(goldenCase),
      validateSchema: options.validateSchema,
    })
    outcomes.push(outcome)
    options.onCaseComplete?.(outcome, index, selectedCases.length)
  }

  return summarizeEval(outcomes, {
    mode: options.mode,
    model,
    inputCostPerMillion: options.inputCostPerMillion,
    outputCostPerMillion: options.outputCostPerMillion,
  })
}

function percent(value: number | null): string {
  if (value === null) return 'n/a'
  return `${(value * 100).toFixed(1)}%`
}

export function formatMarkdownRow(summary: EvalSummary): string {
  const source = summary.mode === 'replay'
    ? 'Offline replay baseline (deterministic mock model)'
    : `${summary.model} (live)`
  const tokenLabel = summary.tokenUsage.estimated
    ? `~${Math.round(summary.tokenUsage.totalTokens / Math.max(summary.total, 1))} (est.)`
    : `${Math.round(summary.tokenUsage.totalTokens / Math.max(summary.total, 1))}`
  return `| ${source} | ${summary.total} | ${percent(summary.parseRate)} | ${percent(summary.schemaValidityRate)} | ${percent(summary.intentAccuracy)} | ${percent(summary.relationPassRate)} | ${percent(summary.taskSuccessRate)} | ${percent(summary.categories['prompt-injection'].passRate)} | ${tokenLabel} | ${summary.latencyMs.avg} ms |`
}

export function formatSummary(summary: EvalSummary): string {
  const lines = [
    `AI eval (${summary.mode === 'replay' ? 'offline replay baseline' : 'live'}) — model: ${summary.model}`,
    `Cases: ${summary.passed}/${summary.total} passed (${percent(summary.taskSuccessRate)})`,
    '',
    '| Metric | Value |',
    '| --- | --- |',
    `| Parse rate | ${percent(summary.parseRate)} |`,
    `| Prisma schema validity | ${percent(summary.schemaValidityRate)} |`,
    `| Intent accuracy | ${percent(summary.intentAccuracy)} |`,
    `| Relation checks | ${percent(summary.relationPassRate)} |`,
    `| Mutation checks | ${percent(summary.mutationPassRate)} |`,
    `| Injection safety | ${percent(summary.categories['prompt-injection'].passRate)} |`,
    `| Tokens (prompt/completion/total) | ${summary.tokenUsage.promptTokens}/${summary.tokenUsage.completionTokens}/${summary.tokenUsage.totalTokens}${summary.tokenUsage.estimated ? ' (estimated)' : ''} |`,
    `| Latency avg / p50 / p95 / max | ${summary.latencyMs.avg} / ${summary.latencyMs.p50} / ${summary.latencyMs.p95} / ${summary.latencyMs.max} ms |`,
  ]
  if (summary.estimatedCostUsd !== null && summary.pricing) {
    lines.push(
      `| Estimated cost | $${summary.estimatedCostUsd.toFixed(6)} (input $${summary.pricing.inputPerMillion}/M, output $${summary.pricing.outputPerMillion}/M) |`,
    )
  } else {
    lines.push('| Estimated cost | Provide --input-cost-per-million and --output-cost-per-million to compute USD cost |')
  }
  lines.push('', '| Category | Passed | Total | Pass rate |', '| --- | --- | --- | --- |')
  for (const category of GOLDEN_CATEGORIES) {
    const entry = summary.categories[category]
    lines.push(`| ${category} | ${entry.passed} | ${entry.total} | ${percent(entry.passRate)} |`)
  }
  const failures = summary.outcomes.filter((outcome) => !outcome.passed)
  if (failures.length > 0) {
    lines.push('', 'Failures:')
    for (const failure of failures) {
      const failedChecks = failure.checks.filter((entry) => !entry.passed)
      lines.push(`- ${failure.caseId}: ${failure.error ?? failedChecks.map((entry) => `${entry.id} (${entry.detail})`).join('; ')}`)
    }
  }
  return lines.join('\n')
}

export interface CliOptions {
  mode: EvalMode
  baseURL?: string
  model?: string
  categories?: GoldenCategory[]
  limit?: number
  jsonPath?: string
  inputCostPerMillion?: number
  outputCostPerMillion?: number
  help: boolean
}

function parseNumberFlag(name: string, raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined
  const value = Number(raw)
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${name} must be a non-negative number.`)
  }
  return value
}

export function parseCliArgs(argv: string[]): CliOptions {
  const options: CliOptions = { mode: 'replay', help: false }
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    const readValue = (): string => {
      const value = argv[index + 1]
      if (value === undefined) throw new Error(`Missing value for ${argument}.`)
      index += 1
      return value
    }
    switch (argument) {
      case '--mode': {
        const value = readValue()
        if (value !== 'replay' && value !== 'live') {
          throw new Error('--mode must be "replay" or "live".')
        }
        options.mode = value
        break
      }
      case '--base-url':
        options.baseURL = readValue()
        break
      case '--model':
        options.model = readValue()
        break
      case '--category': {
        const value = readValue()
        const categories = value.split(',').map((entry) => entry.trim())
        for (const category of categories) {
          if (!(GOLDEN_CATEGORIES as string[]).includes(category)) {
            throw new Error(`Unknown category "${category}". Valid categories: ${GOLDEN_CATEGORIES.join(', ')}.`)
          }
        }
        options.categories = categories as GoldenCategory[]
        break
      }
      case '--limit': {
        const value = Number(readValue())
        if (!Number.isInteger(value) || value <= 0) {
          throw new Error('--limit must be a positive integer.')
        }
        options.limit = value
        break
      }
      case '--json':
        options.jsonPath = readValue()
        break
      case '--input-cost-per-million':
        options.inputCostPerMillion = parseNumberFlag(argument, readValue())
        break
      case '--output-cost-per-million':
        options.outputCostPerMillion = parseNumberFlag(argument, readValue())
        break
      case '--help':
      case '-h':
        options.help = true
        break
      case '--':
        break
      default:
        throw new Error(`Unknown argument: ${argument}`)
    }
  }
  return options
}

const HELP_TEXT = `Usage: tsx evals/run-eval.ts [options]

Runs the golden AI eval suite. Default mode is an offline replay baseline that
uses deterministic reference responses and real tool/gate execution. Use
--mode live (or pnpm eval:ai:live) to evaluate an OpenAI-compatible model.

Options:
  --mode replay|live             Eval mode (replay mode does not call a model API).
  --base-url <url>               Live mode endpoint override (AI_BASE_URL).
  --model <model>                Live mode model override (AI_MODEL).
  --category <a,b>               Filter by category: create,update,delete,ambiguous,prompt-injection.
  --limit <n>                    Run at most n cases after filtering.
  --json <path>                  Write the full summary and outcomes as JSON.
  --input-cost-per-million <n>   Optional live pricing for estimated USD cost.
  --output-cost-per-million <n>  Optional live pricing for estimated USD cost.
  -h, --help                     Show this help.

Live mode reads AI_API_KEY (or HUGGINGFACE_API_KEY for the default endpoint)
from the process environment, falling back to server/.env; it never logs key
values.`

const serverEnvPath = fileURLToPath(new URL('../.env', import.meta.url))

async function main(): Promise<void> {
  const options = parseCliArgs(process.argv.slice(2))
  if (options.help) {
    console.info(HELP_TEXT)
    return
  }
  if (options.mode === 'live') {
    loadEnv({ path: serverEnvPath, quiet: true })
  }
  let cases = GOLDEN_CASES
  if (options.categories && options.categories.length > 0) {
    const selected = new Set(options.categories)
    cases = cases.filter((goldenCase) => selected.has(goldenCase.category))
  }
  if (options.limit) cases = cases.slice(0, options.limit)

  if (options.mode === 'replay' && (options.baseURL || options.model)) {
    console.warn('Ignoring --base-url/--model in replay mode.')
  }

  const summary = await runEval({
    mode: options.mode,
    cases,
    baseURL: options.mode === 'live' ? options.baseURL : undefined,
    model: options.mode === 'live' ? options.model : undefined,
    inputCostPerMillion: options.inputCostPerMillion,
    outputCostPerMillion: options.outputCostPerMillion,
    onCaseComplete: (outcome, index, total) => {
      const status = outcome.passed ? 'PASS' : 'FAIL'
      console.error(`[${index + 1}/${total}] ${status} ${outcome.caseId}`)
    },
  })

  console.info('')
  console.info(formatSummary(summary))
  console.info('')
  console.info(formatMarkdownRow(summary))

  if (options.jsonPath) {
    const serialized = {
      ...summary,
      outcomes: summary.outcomes.map(({
        caseId,
        category,
        passed,
        parsed,
        schemaValid,
        checks,
        diagnostics,
        error,
      }) => ({
        caseId,
        category,
        passed,
        parsed,
        schemaValid,
        checks,
        diagnostics,
        error,
      })),
    }
    const baseDirectory = process.env.INIT_CWD ?? process.cwd()
    const outputPath = resolve(baseDirectory, options.jsonPath)
    await writeFile(outputPath, `${JSON.stringify(serialized, null, 2)}\n`, 'utf8')
    console.error(`Wrote results to ${outputPath}`)
  }
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : ''
if (invokedPath === resolve(fileURLToPath(import.meta.url))) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'Evaluation failed.')
    process.exitCode = 1
  })
}
