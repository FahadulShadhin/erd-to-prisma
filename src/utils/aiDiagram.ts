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

export function getStreamDesignStatus(content: string): string {
  const withoutFence = stripJsonFence(content)
  const relationsIndex = withoutFence.indexOf('"relations"')
  if (relationsIndex !== -1) {
    const from = withoutFence.match(/"from":\s*"([^"]+)"/)?.[1]
    const to = withoutFence.match(/"to":\s*"([^"]+)"/)?.[1]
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
    if (currentField && currentTable) return `Creating field ${currentField} for ${capitalize(currentTable)} table`
    if (currentTable) return `Finalizing ${capitalize(currentTable)} table`
    return 'Finalizing tables'
  }
  return 'Designing tables and relationships'
}
