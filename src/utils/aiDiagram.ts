import type { AIStreamStage } from '../types'
import type { Edge, Node } from '@xyflow/react'
import type { AIGeneratedDiagram, Field } from '../types'
import { generatePrismaSchema } from './generatePrisma'

export interface DiagramTableData {
  name: string
  fields: Field[]
}

function isField(value: unknown): value is Field {
  if (value === null || typeof value !== 'object') return false
  return (
    'name' in value
    && typeof value.name === 'string'
    && 'type' in value
    && typeof value.type === 'string'
    && 'pk' in value
    && typeof value.pk === 'boolean'
    && 'fk' in value
    && typeof value.fk === 'boolean'
    && 'nullable' in value
    && typeof value.nullable === 'boolean'
    && 'unique' in value
    && typeof value.unique === 'boolean'
    && (!('index' in value) || typeof value.index === 'boolean')
  )
}

export function getDiagramTableData(node: Node): DiagramTableData | null {
  const name = node.data.name
  const rawFields = node.data.fields
  if (typeof name !== 'string' || !Array.isArray(rawFields)) return null

  const fields = rawFields.filter(isField)
  if (fields.length !== rawFields.length) return null
  return { name, fields }
}

function isRelationType(value: unknown): value is AIGeneratedDiagram['relations'][number]['type'] {
  return value === 'one-to-one' || value === 'one-to-many'
}

export function createAIDiagramContext(
  nodes: Node[],
  edges: Edge[],
  enums: { name: string; values: string[] }[],
): AIGeneratedDiagram {
  const tableDataById = new Map(nodes.map((node) => [node.id, getDiagramTableData(node)]))
  const tables = nodes.flatMap((node) => {
    const table = tableDataById.get(node.id)
    if (!table) return []
    return [{
      name: table.name,
      fields: table.fields.map(({ name, type, pk, fk, nullable, unique, index }) => ({
        name,
        type,
        pk,
        fk,
        nullable,
        unique,
        index: index ?? false,
      })),
    }]
  })
  const relations = edges.flatMap((edge) => {
    const relationType = edge.data?.relationType
    const from = tableDataById.get(edge.source)?.name
    const to = tableDataById.get(edge.target)?.name
    if (
      !isRelationType(relationType)
      || !from
      || !to
    ) {
      return []
    }
    return [{ type: relationType, from, to }]
  })
  return {
    tables,
    relations,
    enums: enums.map(({ name, values }) => ({ name, values: [...values] })),
  }
}

export function mergeGeneratedTableFields(
  existingFields: Field[],
  generatedFields: Field[],
): Field[] {
  const existingByName = new Map(
    existingFields.map((field) => [field.name.toLowerCase(), field]),
  )
  return generatedFields.map((generatedField) => {
    const existingField = existingByName.get(generatedField.name.toLowerCase())
    if (!existingField) return generatedField
    return {
      ...existingField,
      ...generatedField,
      index: generatedField.index ?? existingField.index,
    }
  })
}

export function generatePrismaSchemaFromAIDiagram(diagram: AIGeneratedDiagram): string {
  const nodes: Node[] = diagram.tables.map(({ name, fields }) => ({
    id: name,
    position: { x: 0, y: 0 },
    data: { name, fields },
  }))
  const edges: Edge[] = diagram.relations.map((relation, index) => ({
    id: `ai-validation-${index}`,
    source: relation.from,
    target: relation.to,
    data: { relationType: relation.type },
  }))
  return generatePrismaSchema(nodes, edges, diagram.enums)
}

function stripJsonFence(content: string): string {
  const fenced = content.match(/```(?:json)?\s*([\s\S]*?)\s*```/)
  const source = fenced?.[1] ?? content.replace(/^\s*```[a-zA-Z0-9]*\s*/i, '')
  return source.trim()
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1)
}

export function formatStreamedContent(content: string, stage: AIStreamStage): string {
  const trimmed = content.trim()
  if (stage !== 'diagram_generation') return trimmed
  const withoutFence = stripJsonFence(trimmed)
  try {
    const parsed: unknown = JSON.parse(withoutFence)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return ''
    }
    const diagram = parsed as Record<string, unknown>
    const lines: string[] = []
    const message = diagram.message
    if (typeof message === 'string' && message.length > 0) lines.push(`Design: ${message}`, '')
    const tables = Array.isArray(diagram.tables) ? diagram.tables : []
    if (tables.length > 0) {
      lines.push(`Tables (${tables.length}):`)
      for (const table of tables) {
        if (typeof table !== 'object' || table === null) continue
        const { name, fields } = table as { name?: unknown; fields?: unknown }
        lines.push(`- ${typeof name === 'string' && name.length > 0 ? name : 'table'}:`)
        if (Array.isArray(fields)) {
          for (const field of fields) {
            if (typeof field !== 'object' || field === null) continue
            const fieldRecord = field as Record<string, unknown>
            const fieldName = String(fieldRecord.name)
            const rawType = String(fieldRecord.type)
            const fieldType = rawType === 'Int_autoinc' ? 'Int (Auto Increment)' : rawType
            const indicators: string[] = []
            if (fieldRecord.pk === true) indicators.push('PK')
            if (fieldRecord.fk === true) indicators.push('FK')
            if (fieldRecord.unique === true) indicators.push('Unique')
            if (fieldRecord.index === true) indicators.push('Indexed')
            if (fieldRecord.nullable === true) indicators.push('Nullable')
            else indicators.push('Required')
            const constraintText = indicators.length > 0 ? ` [${indicators.join(', ')}]` : ''
            lines.push(`  - ${fieldName}: ${fieldType}${constraintText}`)
          }
        }
        lines.push('')
      }
    }
    const relations = Array.isArray(diagram.relations) ? diagram.relations : []
    if (relations.length > 0) {
      lines.push('Relationships:')
      for (const relation of relations) {
        if (typeof relation !== 'object' || relation === null) continue
        const relationRecord = relation as Record<string, unknown>
        lines.push(`- ${String(relationRecord.from)} -> ${String(relationRecord.to)} (${String(relationRecord.type)})`)
      }
      lines.push('')
    }
    const enums = Array.isArray(diagram.enums) ? diagram.enums : []
    if (enums.length > 0) {
      lines.push('Enums:')
      for (const enumDefinition of enums) {
        if (typeof enumDefinition !== 'object' || enumDefinition === null) continue
        const enumRecord = enumDefinition as Record<string, unknown>
        lines.push(`- ${String(enumRecord.name)}: ${Array.isArray(enumRecord.values) ? enumRecord.values.map((value) => String(value)).join(', ') : ''}`)
      }
    }
    return lines.length > 0 ? lines.join('\n') : ''
  } catch {
    // The streamed JSON has not fully arrived yet; nothing to preview yet.
    return ''
  }
}

export function getStreamDesignStatus(content: string, isEditing = false): string {
  const withoutFence = stripJsonFence(content)
  const relationsIndex = withoutFence.indexOf('"relations"')
  if (relationsIndex !== -1) {
    const fromPattern = /"from":\s*"([^"]+)"/g
    const toPattern = /"to":\s*"([^"]+)"/g
    let from: string | undefined
    let to: string | undefined
    let fromMatch: RegExpExecArray | null
    let toMatch: RegExpExecArray | null
    while ((fromMatch = fromPattern.exec(withoutFence)) !== null) {
      from = fromMatch[1]
    }
    while ((toMatch = toPattern.exec(withoutFence)) !== null) {
      to = toMatch[1]
    }
    if (from && to) return `Establishing one-to-many relationship between ${capitalize(from)} and ${capitalize(to)}`
    return 'Establishing relationships'
  }
  const enumsIndex = withoutFence.indexOf('"enums"')
  if (enumsIndex !== -1) return 'Finalizing enum definitions'
  const tablesIndex = withoutFence.indexOf('"tables"')
  if (tablesIndex !== -1) {
    const tableNamePattern = /"name":\s*"([^"]+)",\s*"fields"/g
    let tableNameMatch: RegExpExecArray | null
    let currentTable: string | null = null
    while ((tableNameMatch = tableNamePattern.exec(withoutFence)) !== null) {
      currentTable = tableNameMatch[1]
    }
    const fieldNamePattern = /"name":\s*"([^"]+)",\s*"type"/g
    let fieldNameMatch: RegExpExecArray | null
    let currentField: string | null = null
    while ((fieldNameMatch = fieldNamePattern.exec(withoutFence)) !== null) {
      currentField = fieldNameMatch[1]
    }
    if (currentField && currentTable) {
      if (isEditing) return `Evaluating field ${currentField} for ${capitalize(currentTable)} table`
      return `Creating field ${currentField} for ${capitalize(currentTable)} table`
    }
    if (currentTable) return `Finalizing ${capitalize(currentTable)} table`
    return 'Finalizing tables'
  }
  return isEditing ? 'Evaluating design and relationships' : 'Designing tables and relationships'
}

export function diffAIDiagrams(
  current: AIGeneratedDiagram,
  next: AIGeneratedDiagram,
): string {
  const lines: string[] = []
  const currentTables = new Map(current.tables.map((table) => [table.name, table]))
  const nextTables = new Map(next.tables.map((table) => [table.name, table]))

  const addedTables = next.tables.filter((table) => !currentTables.has(table.name))
  if (addedTables.length > 0) {
    lines.push('New tables:')
    for (const table of addedTables) lines.push(`+ Added table: ${table.name}`)
  }

  const removedTables = current.tables.filter((table) => !nextTables.has(table.name))
  if (removedTables.length > 0) {
    lines.push('Removed tables:')
    for (const table of removedTables) lines.push(`- Removed table: ${table.name}`)
  }

  for (const table of next.tables) {
    const currentTable = currentTables.get(table.name)
    if (!currentTable) continue
    const previousFields = new Map(currentTable.fields.map((field) => [field.name, field]))
    const nextFieldNames = new Set(table.fields.map((field) => field.name.toLowerCase()))
    const addedFields = table.fields.filter((field) => !previousFields.has(field.name))
    const removedFields = currentTable.fields.filter((field) => (
      !nextFieldNames.has(field.name.toLowerCase())
    ))
    const changedFields = table.fields.filter((field) => {
      const previous = previousFields.get(field.name)
      if (!previous) return false
      return (
        previous.type !== field.type
        || previous.pk !== field.pk
        || previous.fk !== field.fk
        || previous.nullable !== field.nullable
        || previous.unique !== field.unique
        || (previous.index ?? false) !== (field.index ?? false)
      )
    })
    if (addedFields.length > 0) lines.push(`+ Added fields to ${table.name}: ${addedFields.map((field) => field.name).join(', ')}`)
    if (removedFields.length > 0) lines.push(`- Removed fields from ${table.name}: ${removedFields.map((field) => field.name).join(', ')}`)
    if (changedFields.length > 0) lines.push(`~ Updated fields in ${table.name}: ${changedFields.map((field) => field.name).join(', ')}`)
  }

  const currentRelations = new Set(current.relations.map((relation) => `${relation.from}->${relation.to}`))
  const addedRelations = next.relations.filter((relation) => !currentRelations.has(`${relation.from}->${relation.to}`))
  if (addedRelations.length > 0) {
    lines.push('Added relationships:')
    for (const relation of addedRelations) lines.push(`+ ${relation.from} -> ${relation.to} (${relation.type})`)
  }

  const addedEnums = next.enums.filter((enumDefinition) => !current.enums.some((candidate) => candidate.name === enumDefinition.name))
  if (addedEnums.length > 0) {
    lines.push('Added enums:')
    for (const enumDefinition of addedEnums) lines.push(`+ ${enumDefinition.name}: ${enumDefinition.values.join(', ')}`)
  }

  if (lines.length === 0) return ''
  return lines.join('\n')
}
