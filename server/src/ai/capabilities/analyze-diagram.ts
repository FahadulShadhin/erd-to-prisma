import type { AIDiagramContext } from '../validate.js'

export interface AIQualityFinding {
  severity: 'error' | 'warning' | 'info'
  code: string
  message: string
}

function prismaScalarType(type: string): string {
  if (type === 'Int_autoinc') return 'Int'
  if (type === 'String_cuid' || type === 'String_uuid') return 'String'
  return type
}

export function analyzeDiagram(diagram: AIDiagramContext): AIQualityFinding[] {
  const findings: AIQualityFinding[] = []
  const tablesByName = new Map<string, AIDiagramContext['tables'][number]>()

  for (const table of diagram.tables) {
    const normalizedName = table.name.toLowerCase()
    if (tablesByName.has(normalizedName)) {
      findings.push({
        severity: 'error',
        code: 'duplicate-table-name',
        message: `Table "${table.name}" duplicates another table name (names are case-insensitive in Prisma).`,
      })
    } else {
      tablesByName.set(normalizedName, table)
    }

    const fieldNames = new Set<string>()
    for (const field of table.fields) {
      const normalizedFieldName = field.name.toLowerCase()
      if (fieldNames.has(normalizedFieldName)) {
        findings.push({
          severity: 'error',
          code: 'duplicate-field-name',
          message: `Table "${table.name}" has duplicate field "${field.name}".`,
        })
      }
      fieldNames.add(normalizedFieldName)
    }

    const primaryKeys = table.fields.filter((field) => field.pk)
    if (primaryKeys.length === 0) {
      findings.push({
        severity: 'warning',
        code: 'missing-primary-key',
        message: `Table "${table.name}" has no primary key.`,
      })
    } else if (primaryKeys.length > 1) {
      findings.push({
        severity: 'error',
        code: 'multiple-primary-keys',
        message: `Table "${table.name}" marks more than one field as its primary key.`,
      })
    }
  }

  const relationPairs = new Set<string>()
  for (const relation of diagram.relations) {
    const from = relation.from.toLowerCase()
    const to = relation.to.toLowerCase()
    if (!tablesByName.has(from) || !tablesByName.has(to)) {
      findings.push({
        severity: 'error',
        code: 'unknown-relation-endpoint',
        message: `Relation "${relation.from}" to "${relation.to}" refers to a table that is not in the diagram.`,
      })
      continue
    }
    if (from === to) {
      findings.push({
        severity: 'error',
        code: 'self-relation',
        message: `Relation on "${relation.from}" points back to the same table, which this diagram format does not support.`,
      })
      continue
    }

    const pair = [from, to].sort().join(':')
    if (relationPairs.has(pair)) {
      findings.push({
        severity: 'error',
        code: 'duplicate-relation',
        message: `More than one relation connects "${relation.from}" and "${relation.to}".`,
      })
      continue
    }
    relationPairs.add(pair)

    if (relation.type === 'one-to-many') {
      const source = tablesByName.get(from)
      const target = tablesByName.get(to)
      const sourcePrimaryKey = source?.fields.find((field) => field.pk)
      const generatedForeignKey = target?.fields.find(
        (field) => field.name.toLowerCase() === `${relation.from}_id`.toLowerCase(),
      )
      if (
        sourcePrimaryKey
        && generatedForeignKey
        && prismaScalarType(sourcePrimaryKey.type) !== prismaScalarType(generatedForeignKey.type)
      ) {
        findings.push({
          severity: 'warning',
          code: 'foreign-key-type-mismatch',
          message: `Field "${relation.to}.${generatedForeignKey.name}" is used for the generated relation to "${relation.from}", but its type differs from the referenced primary key.`,
        })
      }
    } else {
      const source = tablesByName.get(from)
      const target = tablesByName.get(to)
      const sourcePrimaryKey = source?.fields.find((field) => field.pk)
      const generatedForeignKey = target?.fields.find(
        (field) => field.name.toLowerCase() === `${relation.from}_id`.toLowerCase(),
      )
      if (
        sourcePrimaryKey
        && generatedForeignKey
        && prismaScalarType(sourcePrimaryKey.type) !== prismaScalarType(generatedForeignKey.type)
      ) {
        findings.push({
          severity: 'warning',
          code: 'foreign-key-type-mismatch',
          message: `Field "${relation.to}.${generatedForeignKey.name}" is used for the generated one-to-one relation to "${relation.from}", but its type differs from the referenced primary key.`,
        })
      }
    }
  }

  for (const enumDefinition of diagram.enums) {
    const isUsed = diagram.tables.some((table) => table.fields.some(
      (field) => field.type.toLowerCase() === enumDefinition.name.toLowerCase(),
    ))
    if (!isUsed) {
      findings.push({
        severity: 'info',
        code: 'unused-enum',
        message: `Enum "${enumDefinition.name}" is not referenced by any field and will be omitted from the generated Prisma schema.`,
      })
    }
  }

  return findings.slice(0, 25)
}
