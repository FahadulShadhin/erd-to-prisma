import type { Node, Edge } from '@xyflow/react'

type Field = {
  name: string
  type: string
  pk?: boolean
  fk?: boolean
  nullable?: boolean
  unique?: boolean
  index?: boolean
}

type TableNodeData = {
  name?: string
  fields?: Field[]
  junctionTable?: boolean
}

type RelationType = 'one-to-one' | 'one-to-many' | 'many-to-many'

type RelationEdgeData = {
  relationType?: RelationType
}

function getNodeData(node: Node): TableNodeData {
  return (node.data ?? {}) as unknown as TableNodeData
}

function getNodeName(node: Node): string {
  return String(getNodeData(node).name ?? node.id)
}

function getRelationType(edge: Edge): RelationType {
  return (edge.data as unknown as RelationEdgeData | undefined)?.relationType ?? 'one-to-many'
}

function toPrismaType(t: string) {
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
  return map[t] ?? t
}

function capitalize(s: string) {
  if (!s) return s
  return s[0].toUpperCase() + s.slice(1)
}

function pluralizeRelationName(name: string) {
  if (name.endsWith('s')) return name
  if (/[aeiou]y$/i.test(name)) return `${name}s`
  if (name.endsWith('y')) return `${name.slice(0, -1)}ies`
  return `${name}s`
}

export function generatePrismaSchema(
  nodes: Node[],
  edges: Edge[],
  enums: { name: string; values: string[] }[] = [],
  datasourceProvider = 'postgresql'
) {
  const nodeById = Object.fromEntries(nodes.map(n => [n.id, n]))
  // Determine which enums are actually referenced by fields in the nodes.
  const referencedEnumNames = new Set<string>()
  for (const n of nodes) {
    const fields = getNodeData(n).fields ?? []
    for (const f of fields) {
      const prismaType = toPrismaType(f.type)
      if ((enums || []).some((e) => e.name === prismaType)) referencedEnumNames.add(prismaType)
    }
  }

  // Only include enums that are referenced somewhere to keep schema minimal
  const filteredEnums = (enums || []).filter((e) => referencedEnumNames.has(e.name))
  const enumsMap: Record<string, string[]> = Object.fromEntries(filteredEnums.map(e => [e.name, e.values]))
  const models: Record<string, { fields: string[]; relationFields: string[]; constraints: string[] }> = {}

  // Initialize models and fields
  for (const n of nodes) {
    const modelName = capitalize(getNodeName(n))
    models[modelName] = { fields: [], relationFields: [], constraints: [] }

    const fields = getNodeData(n).fields ?? []
    for (const f of fields) {
      const prismaType = toPrismaType(f.type)
      // normalize name and build default line
      const normalized = String(f.name).toLowerCase().replace(/[_\s-]+/g, ' ')
      let line = `  ${f.name} ${prismaType}${f.nullable ? '?' : ''}`

      // Special handling for common timestamp fields: createdAt / updatedAt
      // If the field is a DateTime and its name looks like "created at" or
      // "updated at" (including variants with underscores/dashes), emit a
      // standardized Prisma field: `createdAt DateTime? @default(now())` or
      // `updatedAt DateTime? @default(now()) @updatedAt` and skip other
      // modifiers.
      if (prismaType === 'DateTime') {
        if (/created\s*at|createdat|created_at/.test(normalized)) {
          line = `  createdAt DateTime? @default(now())`
          models[modelName].fields.push(line)
          continue
        }

        if (/updated\s*at|updatedat|updated_at/.test(normalized)) {
          line = `  updatedAt DateTime? @default(now()) @updatedAt`
          models[modelName].fields.push(line)
          continue
        }
      }

      if (f.pk) {
        // Only emit defaults when the user explicitly chose a PK strategy.
        // - Int_autoinc -> autoincrement()
        // - String_cuid -> cuid()
        // - String_uuid -> uuid()
        // If the user chose a plain base type (e.g. `Int` or `String`) as
        // the PK, we just emit `@id` without a default so the choice is
        // explicit and predictable.
        if (f.type === 'Int_autoinc') {
          line += ' @id @default(autoincrement())'
        } else if (f.type === 'String_uuid') {
          line += ' @id @default(uuid())'
        } else if (f.type === 'String_cuid') {
          line += ' @id @default(cuid())'
        } else {
          line += ' @id'
        }
      }

        // If this field's type is an enum we know about, and we didn't already
        // add a @default (e.g., from PK strategy), set the default to the
        // first enum value so generated schema has a sensible default.
        if (enumsMap[prismaType] && enumsMap[prismaType].length > 0 && !line.includes('@default(')) {
          const first = enumsMap[prismaType][0]
          if (first) {
            line += ` @default(${first})`
          }
        }

      if (f.unique && !f.pk) {
        line += ' @unique'
      }

      // Index handling follows index design best practices:
      // - A primary key already implies a unique index (emitted via `@id`),
      //   so we never stack an extra `@@index` on primary keys.
      // - A unique column already carries a unique index, so an additional
      //   regular index would be redundant (over-indexing / duplicate).
      // - Otherwise, an explicit per-field index is emitted as an `@@index`.
      if (f.index && !f.pk && !f.unique && f.name.trim()) {
        const indexLine = `  @@index([${f.name}])`
        if (!models[modelName].constraints.includes(indexLine)) {
          models[modelName].constraints.push(indexLine)
        }
      }

      models[modelName].fields.push(line)
    }

    if (getNodeData(n).junctionTable === true) {
      const foreignKeyFields = fields.filter((field) => field.fk).map((field) => field.name)
      if (foreignKeyFields.length === 2) {
        models[modelName].constraints.push(`  @@unique([${foreignKeyFields.join(', ')}])`)
        // Index design best practice: index the junction foreign keys so
        // lookups joining through the junction are seek operations.
        for (const fk of foreignKeyFields) {
          const indexLine = `  @@index([${fk}])`
          if (!models[modelName].constraints.includes(indexLine)) {
            models[modelName].constraints.push(indexLine)
          }
        }
      }
    }
  }

  const getModelFieldIndex = (modelName: string, fieldName: string) =>
    models[modelName].fields.findIndex((field) =>
      field.trimStart().split(/\s+/, 1)[0]?.toLowerCase() === fieldName.toLowerCase(),
    )

  const getModelFieldName = (modelName: string, fieldName: string) => {
    const field = models[modelName].fields[getModelFieldIndex(modelName, fieldName)]
    return field?.trimStart().split(/\s+/, 1)[0]
  }

  const hasModelField = (modelName: string, fieldName: string) =>
    getModelFieldName(modelName, fieldName) !== undefined

  const ensureUniqueModelField = (modelName: string, fieldName: string, type: string) => {
    const fieldIndex = getModelFieldIndex(modelName, fieldName)
    if (fieldIndex === -1) {
      models[modelName].fields.push(`  ${fieldName} ${type} @unique`)
      return fieldName
    }

    const field = models[modelName].fields[fieldIndex]
    const tokens = field?.trimStart().split(/\s+/)
    // Keep the foreign key type aligned with the referenced primary key so the
    // generated schema stays valid when the field already existed.
    if (tokens && tokens.length >= 2 && tokens[1] !== type) {
      tokens[1] = type
      models[modelName].fields[fieldIndex] = `  ${tokens.join(' ')}`
    }
    if (field && !field.includes('@id') && !field.includes('@unique')) {
      models[modelName].fields[fieldIndex] = `${field} @unique`
    }
    return getModelFieldName(modelName, fieldName) ?? fieldName
  }

  // Process edges to generate relations
  for (const e of edges) {
    const src = nodeById[e.source]
    const tgt = nodeById[e.target]
    if (!src || !tgt) continue

    const srcModel = capitalize(getNodeName(src))
    const tgtModel = capitalize(getNodeName(tgt))
    const relationType = getRelationType(e)

    if (relationType === 'one-to-many') {
      // source (one) -> target (many)
      const srcFields = getNodeData(src).fields ?? []
      const srcPk = srcFields.find((f: Field) => f.pk)
      const srcPkName = srcPk?.name ?? 'id'
      const srcPkType = toPrismaType(srcPk?.type ?? 'Int')

      const fkName = `${getNodeName(src)}_id`
      if (getNodeData(tgt).junctionTable === true) {
        // Junction tables already declare their foreign keys as actual primary
        // key fields on the junction node, so wire the relation without pushing
        // a duplicate foreign key field (e.g. avoid "product_id" next to the real
        // primary key based FK like "code").
        const junctionForeignKeyFields = (getNodeData(tgt).fields ?? []).filter((f) => f.fk).map((f) => f.name)
        // When both tables share the same primary key name (e.g. both default to
        // "id"), the junction foreign keys cannot reuse that shared name twice, so
        // only append "<table name>_id" to the junction table reference.
        const sourceForeignKeyName = junctionForeignKeyFields.includes(srcPkName)
          ? srcPkName
          : `${getNodeName(src)}_id`
        models[tgtModel].relationFields.push(`  ${getNodeName(src)} ${srcModel} @relation(fields: [${sourceForeignKeyName}], references: [${srcPkName}])`)
        models[srcModel].relationFields.push(`  ${pluralizeRelationName(getNodeName(tgt))} ${tgtModel}[]`)
      } else {
        if (!hasModelField(tgtModel, fkName)) {
          models[tgtModel].fields.push(`  ${fkName} ${srcPkType}`)
          const fkIndexLine = `  @@index([${fkName}])`
          if (!models[tgtModel].constraints.includes(fkIndexLine)) {
            models[tgtModel].constraints.push(fkIndexLine)
          }
        } else {
          // The relation foreign key must share the type of the referenced primary
          // key; normalize an existing field so generated schemas stay valid.
          const fkFieldIndex = models[tgtModel].fields.findIndex(
            (field) => field.trimStart().split(/\s+/, 1)[0]?.toLowerCase() === fkName.toLowerCase(),
          )
          const fkTokens = models[tgtModel].fields[fkFieldIndex]?.trimStart().split(/\s+/)
          if (fkTokens && fkTokens.length >= 2 && fkTokens[1] !== srcPkType) {
            fkTokens[1] = srcPkType
            models[tgtModel].fields[fkFieldIndex] = `  ${fkTokens.join(' ')}`
          }
        }
        const relationForeignKeyName = getModelFieldName(tgtModel, fkName) ?? fkName
        models[tgtModel].relationFields.push(`  ${getNodeName(src)} ${srcModel} @relation(fields: [${relationForeignKeyName}], references: [${srcPkName}])`)
        models[srcModel].relationFields.push(`  ${pluralizeRelationName(getNodeName(tgt))} ${tgtModel}[]`)
      }
    } else if (relationType === 'one-to-one') {
      const srcFields = getNodeData(src).fields ?? []
      const srcPk = srcFields.find((f: Field) => f.pk)
      const srcPkName = srcPk?.name ?? 'id'
      const srcPkType = toPrismaType(srcPk?.type ?? 'Int')

      const fkName = `${getNodeName(src)}_id`
      const relationForeignKeyName = ensureUniqueModelField(tgtModel, fkName, srcPkType)
      models[tgtModel].relationFields.push(`  ${getNodeName(src)} ${srcModel} @relation(fields: [${relationForeignKeyName}], references: [${srcPkName}])`)
      models[srcModel].relationFields.push(`  ${getNodeName(tgt)} ${tgtModel}?`)
    } else if (relationType === 'many-to-many') {
      models[srcModel].relationFields.push(`  ${getNodeName(tgt)}s ${tgtModel}[]`)
      models[tgtModel].relationFields.push(`  ${getNodeName(src)}s ${srcModel}[]`)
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
    .map((e) => `enum ${e.name} {
${e.values.map((v) => `  ${v}`).join('\n')}
}
`)
    .join('\n')

  // Ensure there's an extra blank line after enums so models are separated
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
