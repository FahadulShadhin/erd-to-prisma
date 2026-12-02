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
