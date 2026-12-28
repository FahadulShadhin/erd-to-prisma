import type { AIGeneratedDiagram } from './validate.js'

type DiagramTable = AIGeneratedDiagram['tables'][number]
type ModelFields = {
  fields: string[]
  relationFields: string[]
  constraints: string[]
}

function toPrismaType(type: string): string {
  const map: Record<string, string> = {
    String: 'String',
    Int: 'Int',
    Float: 'Float',
    Boolean: 'Boolean',
    DateTime: 'DateTime',
    Json: 'Json',
    Bytes: 'Bytes',
    Int_autoinc: 'Int',
    String_cuid: 'String',
    String_uuid: 'String',
  }
  return map[type] ?? type
}

function capitalize(value: string): string {
  if (!value) return value
  return value[0]!.toUpperCase() + value.slice(1)
}

function pluralizeRelationName(name: string): string {
  if (name.endsWith('s')) return name
  if (/[aeiou]y$/i.test(name)) return `${name}s`
  if (name.endsWith('y')) return `${name.slice(0, -1)}ies`
  return `${name}s`
}

/**
 * Server-side port of the canonical `generatePrismaSchema` in
 * `src/utils/generatePrisma.ts` for AI-generated diagrams. The AI apply gate
 * and evaluation harness need to validate generated schemas on the server
 * without a browser. `server/test/prisma-schema-parity.test.ts` pins the two
 * implementations to identical output.
 */
export function generatePrismaSchemaFromAIDiagram(
  diagram: AIGeneratedDiagram,
  datasourceProvider = 'postgresql',
): string {
  const tablesByName = new Map<string, DiagramTable>(
    diagram.tables.map((table) => [table.name, table]),
  )

  const referencedEnumNames = new Set<string>()
  for (const table of diagram.tables) {
    for (const field of table.fields) {
      const prismaType = toPrismaType(field.type)
      if (diagram.enums.some((enumDefinition) => enumDefinition.name === prismaType)) {
        referencedEnumNames.add(prismaType)
      }
    }
  }

  const filteredEnums = diagram.enums.filter((enumDefinition) => referencedEnumNames.has(enumDefinition.name))
  const enumsMap: Record<string, string[]> = Object.fromEntries(
    filteredEnums.map((enumDefinition) => [enumDefinition.name, enumDefinition.values]),
  )
  const models: Record<string, ModelFields> = {}

  const getModel = (modelName: string): ModelFields => {
    const model = models[modelName]
    if (!model) throw new Error(`Unknown model "${modelName}".`)
    return model
  }

  const getModelFieldIndex = (modelName: string, fieldName: string) =>
    getModel(modelName).fields.findIndex((field) =>
      field.trimStart().split(/\s+/, 1)[0]?.toLowerCase() === fieldName.toLowerCase(),
    )

  const getModelFieldName = (modelName: string, fieldName: string) => {
    const field = getModel(modelName).fields[getModelFieldIndex(modelName, fieldName)]
    return field?.trimStart().split(/\s+/, 1)[0]
  }

  const hasModelField = (modelName: string, fieldName: string) =>
    getModelFieldName(modelName, fieldName) !== undefined

  const hasModelRelationField = (modelName: string, fieldName: string) =>
    getModel(modelName).relationFields.some((field) =>
      field.trimStart().split(/\s+/, 1)[0]?.toLowerCase() === fieldName.toLowerCase(),
    )

  const isModelFieldNameTaken = (modelName: string, fieldName: string) =>
    hasModelField(modelName, fieldName) || hasModelRelationField(modelName, fieldName)

  const allocateScalarFieldName = (modelName: string, fieldName: string) => {
    if (!isModelFieldNameTaken(modelName, fieldName)) return fieldName
    let candidate = `${fieldName}_fk`
    let suffix = 2
    while (isModelFieldNameTaken(modelName, candidate)) {
      candidate = `${fieldName}_fk_${suffix}`
      suffix += 1
    }
    return candidate
  }

  const allocateRelationFieldName = (modelName: string, fieldName: string) => {
    if (!isModelFieldNameTaken(modelName, fieldName)) return fieldName
    let candidate = `${fieldName}_relation`
    let suffix = 2
    while (isModelFieldNameTaken(modelName, candidate)) {
      candidate = `${fieldName}_relation_${suffix}`
      suffix += 1
    }
    return candidate
  }

  for (const table of diagram.tables) {
    const modelName = capitalize(table.name)
    models[modelName] = { fields: [], relationFields: [], constraints: [] }
    const model = getModel(modelName)

    for (const field of table.fields) {
      const prismaType = toPrismaType(field.type)
      const normalized = field.name.toLowerCase().replace(/[_\s-]+/g, ' ')
      let line = `  ${field.name} ${prismaType}${field.nullable ? '?' : ''}`

      if (prismaType === 'DateTime' && !field.pk) {
        if (/created\s*at|createdat|created_at/.test(normalized)) {
          const timestampFieldName = !hasModelField(modelName, 'createdAt')
            ? 'createdAt'
            : (field.name.toLowerCase() !== 'createdat' && !hasModelField(modelName, field.name)
                ? field.name
                : allocateScalarFieldName(modelName, 'createdAt'))
          model.fields.push(`  ${timestampFieldName} DateTime? @default(now())`)
          continue
        }

        if (/updated\s*at|updatedat|updated_at/.test(normalized)) {
          const timestampFieldName = !hasModelField(modelName, 'updatedAt')
            ? 'updatedAt'
            : (field.name.toLowerCase() !== 'updatedat' && !hasModelField(modelName, field.name)
                ? field.name
                : allocateScalarFieldName(modelName, 'updatedAt'))
          model.fields.push(`  ${timestampFieldName} DateTime? @default(now()) @updatedAt`)
          continue
        }
      }

      if (field.pk) {
        if (field.type === 'Int_autoinc') {
          line += ' @id @default(autoincrement())'
        } else if (field.type === 'String_uuid') {
          line += ' @id @default(uuid())'
        } else if (field.type === 'String_cuid') {
          line += ' @id @default(cuid())'
        } else {
          line += ' @id'
        }
      }

      const enumValues = enumsMap[prismaType]
      if (enumValues && enumValues.length > 0 && !line.includes('@default(')) {
        const firstValue = enumValues[0]
        if (firstValue) line += ` @default(${firstValue})`
      }

      if (field.unique && !field.pk) {
        line += ' @unique'
      }

      if (field.index && !field.pk && !field.unique && field.name.trim()) {
        const indexLine = `  @@index([${field.name}])`
        if (!model.constraints.includes(indexLine)) {
          model.constraints.push(indexLine)
        }
      }

      model.fields.push(line)
    }
  }

  const normalizeModelFieldType = (modelName: string, fieldIndex: number, type: string) => {
    const model = getModel(modelName)
    const tokens = model.fields[fieldIndex]?.trimStart().split(/\s+/)
    if (tokens && tokens.length >= 2 && tokens[1] !== type) {
      tokens[1] = type
      model.fields[fieldIndex] = `  ${tokens.join(' ')}`
    }
  }

  const ensureUniqueModelField = (modelName: string, fieldName: string, type: string) => {
    const model = getModel(modelName)
    const fieldIndex = getModelFieldIndex(modelName, fieldName)
    if (fieldIndex === -1) {
      const uniqueFieldName = allocateScalarFieldName(modelName, fieldName)
      model.fields.push(`  ${uniqueFieldName} ${type} @unique`)
      return uniqueFieldName
    }

    normalizeModelFieldType(modelName, fieldIndex, type)
    const updatedField = model.fields[fieldIndex]
    if (updatedField && !updatedField.includes('@id') && !updatedField.includes('@unique')) {
      model.fields[fieldIndex] = `${updatedField} @unique`
    }
    return getModelFieldName(modelName, fieldName) ?? fieldName
  }

  for (const relation of diagram.relations) {
    const sourceTable = tablesByName.get(relation.from)
    const targetTable = tablesByName.get(relation.to)
    if (!sourceTable || !targetTable) continue

    const sourceModel = capitalize(sourceTable.name)
    const targetModel = capitalize(targetTable.name)
    const sourcePrimaryKey = sourceTable.fields.find((field) => field.pk)
    const sourcePrimaryKeyName = sourcePrimaryKey?.name ?? 'id'
    const sourcePrimaryKeyType = toPrismaType(sourcePrimaryKey?.type ?? 'Int')

    if (relation.type === 'one-to-many') {
      const foreignKeyFieldName = `${sourceTable.name}_id`
      let relationForeignKeyName: string
      if (!hasModelField(targetModel, foreignKeyFieldName)) {
        const newFieldName = allocateScalarFieldName(targetModel, foreignKeyFieldName)
        const targetModelFields = getModel(targetModel)
        targetModelFields.fields.push(`  ${newFieldName} ${sourcePrimaryKeyType}`)
        const foreignKeyIndexLine = `  @@index([${newFieldName}])`
        if (!targetModelFields.constraints.includes(foreignKeyIndexLine)) {
          targetModelFields.constraints.push(foreignKeyIndexLine)
        }
        relationForeignKeyName = newFieldName
      } else {
        const foreignKeyFieldIndex = getModelFieldIndex(targetModel, foreignKeyFieldName)
        normalizeModelFieldType(targetModel, foreignKeyFieldIndex, sourcePrimaryKeyType)
        relationForeignKeyName = getModelFieldName(targetModel, foreignKeyFieldName) ?? foreignKeyFieldName
      }
      const targetRelationName = allocateRelationFieldName(targetModel, sourceTable.name)
      getModel(targetModel).relationFields.push(
        `  ${targetRelationName} ${sourceModel} @relation(fields: [${relationForeignKeyName}], references: [${sourcePrimaryKeyName}])`,
      )
      const inverseRelationName = allocateRelationFieldName(sourceModel, pluralizeRelationName(targetTable.name))
      getModel(sourceModel).relationFields.push(`  ${inverseRelationName} ${targetModel}[]`)
    } else {
      const foreignKeyFieldName = `${sourceTable.name}_id`
      const relationForeignKeyName = ensureUniqueModelField(
        targetModel,
        foreignKeyFieldName,
        sourcePrimaryKeyType,
      )
      const targetRelationName = allocateRelationFieldName(targetModel, sourceTable.name)
      getModel(targetModel).relationFields.push(
        `  ${targetRelationName} ${sourceModel} @relation(fields: [${relationForeignKeyName}], references: [${sourcePrimaryKeyName}])`,
      )
      const sourceRelationName = allocateRelationFieldName(sourceModel, targetTable.name)
      getModel(sourceModel).relationFields.push(`  ${sourceRelationName} ${targetModel}?`)
    }
  }

  const header = `generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "${datasourceProvider}"
  url      = env("DATABASE_URL")
}

`

  const enumBlocks = filteredEnums
    .map((enumDefinition) => `enum ${enumDefinition.name} {
${enumDefinition.values.map((value) => `  ${value}`).join('\n')}
}
`)
    .join('\n')

  const enumSection = enumBlocks ? enumBlocks + '\n' : ''

  const body = Object.entries(models).map(([name, { fields, relationFields, constraints }]) => {
    const all = [...fields, ...relationFields, ...constraints]
    return `model ${name} {
${all.join('\n')}
}
`
  }).join('\n')

  return header + enumSection + body
}
