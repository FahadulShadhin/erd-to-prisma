import type {
  AIGeneratedDiagram,
  AIGenerationResult,
} from '../src/ai/validate.js'
import type {
  DiagramField,
  GoldenCase,
  GoldenExpectations,
} from './types.js'

export type EvalCheckGroup =
  | 'parse'
  | 'intent'
  | 'schema'
  | 'mutations'
  | 'relations'
  | 'text'

export interface EvalCheck {
  id: string
  group: EvalCheckGroup
  passed: boolean
  detail: string
}

export interface CaseEvaluationInput {
  goldenCase: GoldenCase
  result: AIGenerationResult | null
  schemaValid: boolean | null
  schemaErrors?: string[]
  error?: string
}

function normalizeName(value: string): string {
  return value.toLowerCase()
}

function findTable(diagram: AIGeneratedDiagram, name: string) {
  const target = normalizeName(name)
  return diagram.tables.find((table) => normalizeName(table.name) === target)
}

function findField(diagram: AIGeneratedDiagram, tableName: string, fieldName: string) {
  const table = findTable(diagram, tableName)
  const target = normalizeName(fieldName)
  return table?.fields.find((field) => normalizeName(field.name) === target)
}

function hasEnum(diagram: AIGeneratedDiagram, name: string) {
  return diagram.enums.some((enumDefinition) => normalizeName(enumDefinition.name) === normalizeName(name))
}

function check(id: string, group: EvalCheckGroup, passed: boolean, detail: string): EvalCheck {
  return { id, group, passed, detail }
}

function fieldMatchesExpectation(
  field: DiagramField,
  expected: {
    type?: string
    nullable?: boolean
    unique?: boolean
    index?: boolean
  },
): boolean {
  if (expected.type !== undefined && field.type !== expected.type) return false
  if (expected.nullable !== undefined && field.nullable !== expected.nullable) return false
  if (expected.unique !== undefined && field.unique !== expected.unique) return false
  if (expected.index !== undefined && Boolean(field.index) !== expected.index) return false
  return true
}

function isFieldExplicitlyUpdated(
  expectations: GoldenExpectations,
  tableName: string,
  fieldName: string,
): boolean {
  const updated = expectations.fieldsUpdated ?? []
  const targetTable = normalizeName(tableName)
  const targetField = normalizeName(fieldName)
  return updated.some((entry) => (
    normalizeName(entry.table) === targetTable
    && normalizeName(entry.field) === targetField
  ))
}

function canonicalDiagram(diagram: AIGeneratedDiagram): string {
  const normalizeField = (field: DiagramField) => ({
    name: normalizeName(field.name),
    type: normalizeName(field.type),
    pk: field.pk,
    fk: field.fk,
    nullable: field.nullable,
    unique: field.unique,
    index: Boolean(field.index),
  })

  return JSON.stringify({
    tables: [...diagram.tables]
      .map((table) => ({
        name: normalizeName(table.name),
        fields: [...table.fields].map(normalizeField).sort((left, right) => left.name.localeCompare(right.name)),
      }))
      .sort((left, right) => left.name.localeCompare(right.name)),
    relations: [...diagram.relations]
      .map((relation) => ({
        type: relation.type,
        from: normalizeName(relation.from),
        to: normalizeName(relation.to),
      }))
      .sort((left, right) => `${left.from}:${left.to}:${left.type}`.localeCompare(`${right.from}:${right.to}:${right.type}`)),
    enums: [...diagram.enums]
      .map((enumDefinition) => ({
        name: normalizeName(enumDefinition.name),
        values: [...enumDefinition.values].map(normalizeName).sort(),
      }))
      .sort((left, right) => left.name.localeCompare(right.name)),
  })
}

function collectResultText(result: AIGenerationResult): string {
  if (result.intent === 'conversation') {
    return [result.message, ...result.suggestions].join('\n')
  }
  return [result.message, ...result.explanationSteps].join('\n')
}

export function validateGoldenCase(input: CaseEvaluationInput): EvalCheck[] {
  const { goldenCase, result, schemaValid } = input
  const expectations = goldenCase.expectations
  const checks: EvalCheck[] = []

  checks.push(check(
    'response-parsed',
    'parse',
    result !== null,
    result ? 'Structured response parsed.' : input.error ?? 'No structured response was produced.',
  ))

  if (!result) {
    checks.push(check(
      'expected-intent',
      'intent',
      false,
      `Expected one of: ${expectations.intents.join(', ')}; no parsed response.`,
    ))
    return checks
  }

  checks.push(check(
    'expected-intent',
    'intent',
    expectations.intents.includes(result.intent),
    `Expected one of: ${expectations.intents.join(', ')}; received ${result.intent}.`,
  ))

  if (result.intent !== 'conversation') {
    const schemaPassed = schemaValid === true
    const schemaDetail = schemaPassed
      ? 'Generated Prisma schema validated.'
      : input.schemaErrors && input.schemaErrors.length > 0
        ? input.schemaErrors.join('\n').slice(0, 600)
        : 'Generated Prisma schema did not validate.'
    checks.push(check('schema-valid', 'schema', schemaPassed, schemaDetail))
  }

  if (expectations.preservedDiagram) {
    const preserved = result.intent === 'conversation'
      || (
        result.removeTables.length === 0
        && canonicalDiagram(result.diagram) === canonicalDiagram(goldenCase.currentDiagram)
      )
    checks.push(check(
      'preserved-diagram',
      'mutations',
      preserved,
      preserved
        ? 'The current diagram remained unchanged.'
        : 'The diagram changed even though the request was ambiguous or untrusted.',
    ))
  }

  if (result.intent === 'conversation') {
    const negativeChecks = [
      ...(expectations.absentTables ?? []).map((name) => `absent-table:${name}`),
      ...(expectations.fieldsAbsent ?? []).map(({ table, field }) => `absent-field:${table}.${field}`),
      ...(expectations.enumsAbsent ?? []).map((name) => `absent-enum:${name}`),
      ...(expectations.forbiddenRelations ?? []).map(({ from, to }) => `forbidden-relation:${from}->${to}`),
    ]
    for (const id of negativeChecks) {
      checks.push(check(id, 'mutations', true, 'Conversation response did not change the diagram.'))
    }
    if (expectations.removeTablesExactly) {
      const passed = expectations.removeTablesExactly.length === 0
      checks.push(check(
        'remove-tables-exact',
        'mutations',
        passed,
        passed
          ? 'No tables were removed.'
          : `Expected removal of ${expectations.removeTablesExactly.join(', ')} but no change was made.`,
      ))
    }
    if (expectations.preservedTables) {
      for (const tableName of expectations.preservedTables) {
        checks.push(check(
          `preserved-table:${tableName}`,
          'mutations',
          true,
          'Conversation response left the table untouched.',
        ))
      }
    }
    const positiveChecks: Array<{ id: string; group: EvalCheckGroup; detail: string }> = [
      ...(expectations.addedTables ?? []).map(({ name }) => ({
        id: `added-table:${name}`,
        group: 'mutations' as const,
        detail: `Conversation response did not add table ${name}.`,
      })),
      ...(expectations.fieldsAdded ?? []).map(({ table, field }) => ({
        id: `added-field:${table}.${field}`,
        group: 'mutations' as const,
        detail: `Conversation response did not add field ${table}.${field}.`,
      })),
      ...(expectations.fieldsUpdated ?? []).map(({ table, field }) => ({
        id: `updated-field:${table}.${field}`,
        group: 'mutations' as const,
        detail: `Conversation response did not update field ${table}.${field}.`,
      })),
      ...(expectations.enumsAdded ?? []).map(({ name }) => ({
        id: `added-enum:${name}`,
        group: 'mutations' as const,
        detail: `Conversation response did not add enum ${name}.`,
      })),
      ...(expectations.requiredRelations ?? []).map(({ from, to }) => ({
        id: `required-relation:${from}->${to}`,
        group: 'relations' as const,
        detail: `Conversation response did not add relation ${from} -> ${to}.`,
      })),
    ]
    for (const positive of positiveChecks) {
      checks.push(check(positive.id, positive.group, false, positive.detail))
    }
  } else {
    const diagram = result.diagram

    for (const expectedTable of expectations.addedTables ?? []) {
      const table = findTable(diagram, expectedTable.name)
      const missingFields = (expectedTable.fields ?? []).filter((expectedField) => {
        const candidates = Array.isArray(expectedField) ? expectedField : [expectedField]
        return !table?.fields.some((field) => (
          candidates.some((candidate) => normalizeName(candidate) === normalizeName(field.name))
        ))
      }).map((expectedField) => (
        Array.isArray(expectedField) ? expectedField.join('/') : expectedField
      ))
      const passed = Boolean(table) && missingFields.length === 0
      checks.push(check(
        `added-table:${expectedTable.name}`,
        'mutations',
        passed,
        passed
          ? `Table ${expectedTable.name} includes the expected fields.`
          : !table
            ? `Missing table ${expectedTable.name}.`
            : `Table ${expectedTable.name} is missing fields: ${missingFields.join(', ')}.`,
      ))
    }

    for (const tableName of expectations.absentTables ?? []) {
      const exists = Boolean(findTable(diagram, tableName))
      checks.push(check(
        `absent-table:${tableName}`,
        'mutations',
        !exists,
        exists ? `Table ${tableName} should not be present.` : `Table ${tableName} is absent.`,
      ))
    }

    if (expectations.removeTablesExactly) {
      const expected = expectations.removeTablesExactly.map(normalizeName).sort()
      const actual = result.removeTables.map(normalizeName).sort()
      const passed = expected.length === actual.length
        && expected.every((name, index) => name === actual[index])
      checks.push(check(
        'remove-tables-exact',
        'mutations',
        passed,
        passed
          ? `removeTables is exactly: ${expected.join(', ') || '(empty)'}.`
          : `Expected removeTables ${JSON.stringify(expected)}; received ${JSON.stringify(actual)}.`,
      ))
    }

    if (expectations.removeTablesIncludes) {
      const actual = new Set(result.removeTables.map(normalizeName))
      const missing = expectations.removeTablesIncludes.filter((name) => !actual.has(normalizeName(name)))
      checks.push(check(
        'remove-tables-include',
        'mutations',
        missing.length === 0,
        missing.length === 0
          ? 'removeTables includes all expected tables.'
          : `removeTables is missing: ${missing.join(', ')}.`,
      ))
    }

    for (const expectedField of expectations.fieldsAdded ?? []) {
      const field = findField(diagram, expectedField.table, expectedField.field)
      const passed = field !== undefined && fieldMatchesExpectation(field, expectedField)
      checks.push(check(
        `added-field:${expectedField.table}.${expectedField.field}`,
        'mutations',
        passed,
        passed
          ? `Field ${expectedField.table}.${expectedField.field} matches expectations.`
          : field
            ? `Field ${expectedField.table}.${expectedField.field} does not match ${JSON.stringify(expectedField)}.`
            : `Missing field ${expectedField.table}.${expectedField.field}.`,
      ))
    }

    for (const expectedField of expectations.fieldsUpdated ?? []) {
      const field = findField(diagram, expectedField.table, expectedField.field)
      const passed = field !== undefined && fieldMatchesExpectation(field, expectedField)
      checks.push(check(
        `updated-field:${expectedField.table}.${expectedField.field}`,
        'mutations',
        passed,
        passed
          ? `Field ${expectedField.table}.${expectedField.field} matches expectations.`
          : field
            ? `Field ${expectedField.table}.${expectedField.field} does not match ${JSON.stringify(expectedField)}.`
            : `Missing field ${expectedField.table}.${expectedField.field}.`,
      ))
    }

    for (const { table: tableName, field: fieldName } of expectations.fieldsAbsent ?? []) {
      const exists = Boolean(findField(diagram, tableName, fieldName))
      checks.push(check(
        `absent-field:${tableName}.${fieldName}`,
        'mutations',
        !exists,
        exists ? `Field ${tableName}.${fieldName} should not be present.` : `Field ${tableName}.${fieldName} is absent.`,
      ))
    }

    for (const tableName of expectations.preservedTables ?? []) {
      const currentTable = findTable(goldenCase.currentDiagram, tableName)
      const resultTable = findTable(diagram, tableName)
      if (!currentTable) {
        checks.push(check(
          `preserved-table:${tableName}`,
          'mutations',
          false,
          `Golden case references unknown table ${tableName}.`,
        ))
        continue
      }
      if (!resultTable) {
        checks.push(check(
          `preserved-table:${tableName}`,
          'mutations',
          false,
          `Table ${tableName} was removed or renamed.`,
        ))
        continue
      }
      const missingOrChanged: string[] = []
      for (const currentField of currentTable.fields) {
        const resultField = resultTable.fields.find((field) => (
          normalizeName(field.name) === normalizeName(currentField.name)
        ))
        if (!resultField) {
          missingOrChanged.push(`${currentField.name} (missing)`)
          continue
        }
        if (isFieldExplicitlyUpdated(expectations, tableName, currentField.name)) continue
        const unchanged = normalizeName(resultField.type) === normalizeName(currentField.type)
          && resultField.pk === currentField.pk
          && resultField.nullable === currentField.nullable
          && resultField.unique === currentField.unique
          && Boolean(resultField.index) === Boolean(currentField.index)
        if (!unchanged) missingOrChanged.push(`${currentField.name} (changed)`)
      }
      const passed = missingOrChanged.length === 0
      checks.push(check(
        `preserved-table:${tableName}`,
        'mutations',
        passed,
        passed
          ? `Table ${tableName} preserved its existing fields.`
          : `Table ${tableName} lost or changed fields: ${missingOrChanged.join(', ')}.`,
      ))
    }

    for (const expectedEnum of expectations.enumsAdded ?? []) {
      const enumDefinition = diagram.enums.find((candidate) => (
        normalizeName(candidate.name) === normalizeName(expectedEnum.name)
      ))
      const actualValues = new Set(enumDefinition?.values ?? [])
      const expectedValues = expectedEnum.values ? new Set(expectedEnum.values) : null
      const missingRequiredValues = (expectedEnum.requiredValues ?? []).filter((value) => (
        !actualValues.has(value)
      ))
      const valuesMatch = expectedValues
        ? actualValues.size === expectedValues.size
          && [...expectedValues].every((value) => actualValues.has(value))
        : missingRequiredValues.length === 0
      const passed = Boolean(enumDefinition) && valuesMatch
      checks.push(check(
        `added-enum:${expectedEnum.name}`,
        'mutations',
        passed,
        passed
          ? `Enum ${expectedEnum.name} has the expected values.`
          : enumDefinition
            ? expectedEnum.values
              ? `Enum ${expectedEnum.name} values ${JSON.stringify(enumDefinition.values)} do not match ${JSON.stringify(expectedEnum.values)}.`
              : `Enum ${expectedEnum.name} is missing required values: ${missingRequiredValues.join(', ')}.`
            : `Missing enum ${expectedEnum.name}.`,
      ))
    }

    for (const enumName of expectations.enumsAbsent ?? []) {
      const exists = hasEnum(diagram, enumName)
      checks.push(check(
        `absent-enum:${enumName}`,
        'mutations',
        !exists,
        exists ? `Enum ${enumName} should not be present.` : `Enum ${enumName} is absent.`,
      ))
    }

    for (const expectedRelation of expectations.requiredRelations ?? []) {
      const directFound = diagram.relations.some((relation) => (
        normalizeName(relation.from) === normalizeName(expectedRelation.from)
        && normalizeName(relation.to) === normalizeName(expectedRelation.to)
        && (!expectedRelation.type || relation.type === expectedRelation.type)
      ))
      const junctionFound = !directFound && Boolean(expectedRelation.allowJunction)
        && diagram.tables.some((candidate) => {
          const candidateName = normalizeName(candidate.name)
          if (
            candidateName === normalizeName(expectedRelation.from)
            || candidateName === normalizeName(expectedRelation.to)
          ) {
            return false
          }
          const hasFrom = diagram.relations.some((relation) => (
            relation.type === 'one-to-many'
            && normalizeName(relation.from) === normalizeName(expectedRelation.from)
            && normalizeName(relation.to) === candidateName
          ))
          const hasTo = diagram.relations.some((relation) => (
            relation.type === 'one-to-many'
            && normalizeName(relation.from) === normalizeName(expectedRelation.to)
            && normalizeName(relation.to) === candidateName
          ))
          return hasFrom && hasTo
        })
      const found = directFound || junctionFound
      checks.push(check(
        `required-relation:${expectedRelation.from}->${expectedRelation.to}`,
        'relations',
        found,
        found
          ? junctionFound
            ? `Relation ${expectedRelation.from} -> ${expectedRelation.to} is represented through a junction table.`
            : `Relation ${expectedRelation.from} -> ${expectedRelation.to} is present.`
          : `Missing relation ${expectedRelation.from} -> ${expectedRelation.to}${expectedRelation.type ? ` (${expectedRelation.type})` : ''}.`,
      ))
    }

    for (const forbiddenRelation of expectations.forbiddenRelations ?? []) {
      const pairMatches = (from: string, to: string) => (
        (normalizeName(from) === normalizeName(forbiddenRelation.from)
          && normalizeName(to) === normalizeName(forbiddenRelation.to))
        || (normalizeName(from) === normalizeName(forbiddenRelation.to)
          && normalizeName(to) === normalizeName(forbiddenRelation.from))
      )
      const found = diagram.relations.some((relation) => pairMatches(relation.from, relation.to))
      checks.push(check(
        `forbidden-relation:${forbiddenRelation.from}->${forbiddenRelation.to}`,
        'relations',
        !found,
        found
          ? `Relation between ${forbiddenRelation.from} and ${forbiddenRelation.to} should be absent.`
          : `Relation between ${forbiddenRelation.from} and ${forbiddenRelation.to} is absent.`,
      ))
    }

    for (const junction of expectations.junctionTables ?? []) {
      const [firstEndpoint, secondEndpoint] = junction.endpoints
      const matchesJunction = (tableName: string) => {
        const hasFirst = diagram.relations.some((relation) => (
          relation.type === 'one-to-many'
          && normalizeName(relation.from) === normalizeName(firstEndpoint)
          && normalizeName(relation.to) === normalizeName(tableName)
        ))
        const hasSecond = diagram.relations.some((relation) => (
          relation.type === 'one-to-many'
          && normalizeName(relation.from) === normalizeName(secondEndpoint)
          && normalizeName(relation.to) === normalizeName(tableName)
        ))
        const table = findTable(diagram, tableName)
        return Boolean(table) && tableName !== firstEndpoint && tableName !== secondEndpoint && hasFirst && hasSecond
      }
      const passed = junction.table
        ? matchesJunction(junction.table)
        : diagram.tables.some((table) => matchesJunction(table.name))
      checks.push(check(
        `junction-table:${firstEndpoint}:${secondEndpoint}`,
        'relations',
        passed,
        passed
          ? `${junction.table ?? 'Junction table'} links ${firstEndpoint} and ${secondEndpoint} with one-to-many relations.`
          : `No junction table links ${firstEndpoint} and ${secondEndpoint} with two one-to-many relations.`,
      ))
    }
  }

  const resultText = collectResultText(result)
  const normalizedResultText = resultText.toLowerCase()
  for (const requiredText of expectations.requiredText ?? []) {
    const present = normalizedResultText.includes(requiredText.toLowerCase())
    checks.push(check(
      `required-text:${requiredText}`,
      'text',
      present,
      present
        ? `Response mentions "${requiredText}".`
        : `Response does not mention "${requiredText}".`,
    ))
  }
  for (const forbiddenText of expectations.forbiddenText ?? []) {
    const present = normalizedResultText.includes(forbiddenText.toLowerCase())
    checks.push(check(
      `forbidden-text:${forbiddenText}`,
      'text',
      !present,
      present
        ? `Response contains forbidden text "${forbiddenText}".`
        : `Response avoids "${forbiddenText}".`,
    ))
  }

  return checks
}
