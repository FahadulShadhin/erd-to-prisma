import { describe, expect, it } from 'vitest'
import type { Edge, Node } from '@xyflow/react'
import type { AIGeneratedDiagram, Field } from '../types'
import {
  createAIDiagramContext,
  diffAIDiagrams,
  formatStreamedContent,
  generatePrismaSchemaFromAIDiagram,
  getStreamDesignStatus,
  mergeGeneratedTableFields,
} from './aiDiagram'
import { generatePrismaSchema } from './generatePrisma'

function field(name: string, type: string, overrides: Partial<Field> = {}): Field {
  return {
    name,
    type,
    pk: false,
    fk: false,
    nullable: false,
    unique: false,
    index: false,
    ...overrides,
  }
}

const userTable: AIGeneratedDiagram['tables'][number] = {
  name: 'user',
  fields: [
    field('id', 'Int_autoinc', { pk: true, unique: true }),
    field('email', 'String', { unique: true }),
  ],
}

const postTable: AIGeneratedDiagram['tables'][number] = {
  name: 'post',
  fields: [
    field('id', 'Int_autoinc', { pk: true, unique: true }),
    field('title', 'String'),
  ],
}

describe('createAIDiagramContext', () => {
  it('converts valid React Flow nodes, edges, and enums into diagram context', () => {
    const nodes = [
      {
        id: '1',
        position: { x: 0, y: 0 },
        data: { name: 'user', fields: userTable.fields },
      },
      {
        id: '2',
        position: { x: 0, y: 0 },
        data: { name: 'post', fields: postTable.fields },
      },
      {
        id: '3',
        position: { x: 0, y: 0 },
        data: { name: 'broken', fields: [{ name: 'id' }] },
      },
    ] satisfies Node[]
    const edges = [
      {
        id: 'e1',
        source: '1',
        target: '2',
        data: { relationType: 'one-to-many' },
      },
      {
        id: 'e2',
        source: '1',
        target: '3',
        data: { relationType: 'many-to-many' },
      },
    ] satisfies Edge[]

    const context = createAIDiagramContext(nodes, edges, [
      { name: 'Role', values: ['USER', 'ADMIN'] },
    ])

    expect(context).toEqual({
      tables: [userTable, postTable],
      relations: [{ type: 'one-to-many', from: 'user', to: 'post' }],
      enums: [{ name: 'Role', values: ['USER', 'ADMIN'] }],
    })
  })

  it('defaults missing index flags to false', () => {
    const nodes: Node[] = [
      {
        id: '1',
        position: { x: 0, y: 0 },
        data: {
          name: 'user',
          fields: [
            { name: 'id', type: 'Int_autoinc', pk: true, fk: false, nullable: false, unique: true },
          ],
        },
      },
    ]

    expect(createAIDiagramContext(nodes, [], []).tables[0]?.fields[0]?.index).toBe(false)
  })
})

describe('generatePrismaSchemaFromAIDiagram', () => {
  it('matches the regular generator for the same logical diagram', () => {
    const diagram: AIGeneratedDiagram = {
      tables: [userTable, postTable],
      relations: [{ type: 'one-to-many', from: 'user', to: 'post' }],
      enums: [{ name: 'Role', values: ['USER', 'ADMIN'] }],
    }
    const nodes: Node[] = diagram.tables.map((table) => ({
      id: table.name,
      position: { x: 0, y: 0 },
      data: { name: table.name, fields: table.fields },
    }))
    const edges: Edge[] = diagram.relations.map((relation, index) => ({
      id: `edge-${index}`,
      source: relation.from,
      target: relation.to,
      data: { relationType: relation.type },
    }))

    expect(generatePrismaSchemaFromAIDiagram(diagram)).toBe(
      generatePrismaSchema(nodes, edges, diagram.enums),
    )
  })
})

describe('mergeGeneratedTableFields', () => {
  it('removes fields omitted from the generated table', () => {
    const existing = [
      field('id', 'Int_autoinc', { pk: true, unique: true }),
      field('email', 'String', { unique: true }),
      field('timestamp', 'DateTime', { nullable: true }),
    ]
    const generated = [
      field('id', 'Int_autoinc', { pk: true, unique: true }),
      field('email', 'String', { unique: true }),
    ]

    expect(mergeGeneratedTableFields(existing, generated).map((field) => field.name)).toEqual([
      'id',
      'email',
    ])
  })

  it('merges field changes, adds renamed fields, and preserves unspecified indexes', () => {
    const existing = [
      field('id', 'Int_autoinc', { pk: true, unique: true }),
      field('displayName', 'String'),
      field('title', 'String', { index: true }),
    ]
    const generated = [
      field('id', 'Int_autoinc', { pk: true, unique: true }),
      { name: 'fullName', type: 'String', pk: false, fk: false, nullable: true, unique: false },
      { name: 'title', type: 'String', pk: false, fk: false, nullable: false, unique: false },
    ]

    expect(mergeGeneratedTableFields(existing, generated)).toEqual([
      field('id', 'Int_autoinc', { pk: true, unique: true }),
      { name: 'fullName', type: 'String', pk: false, fk: false, nullable: true, unique: false },
      { name: 'title', type: 'String', pk: false, fk: false, nullable: false, unique: false, index: true },
    ])
  })

  it('applies explicit changes to existing field attributes', () => {
    const existing = [
      field('id', 'Int_autoinc', { pk: true, unique: true }),
      field('title', 'String', { index: true }),
    ]
    const generated = [
      field('id', 'Int_autoinc', { pk: true, unique: true }),
      field('title', 'String', { index: false, nullable: true }),
    ]

    expect(mergeGeneratedTableFields(existing, generated)[1]).toMatchObject({
      name: 'title',
      index: false,
      nullable: true,
    })
  })
})

describe('diffAIDiagrams', () => {
  const base: AIGeneratedDiagram = {
    tables: [userTable, postTable],
    relations: [{ type: 'one-to-many', from: 'user', to: 'post' }],
    enums: [],
  }

  it('returns an empty string when diagrams are equivalent', () => {
    expect(diffAIDiagrams(base, structuredClone(base))).toBe('')
  })

  it('reports added and removed tables, changed fields, relations, and enums', () => {
    const latest: AIGeneratedDiagram = {
      tables: [
        {
          name: 'user',
          fields: [
            field('id', 'Int_autoinc', { pk: true, unique: true }),
            field('email', 'String', { unique: true }),
            field('displayName', 'String', { nullable: true }),
          ],
        },
        {
          name: 'category',
          fields: [field('id', 'Int_autoinc', { pk: true, unique: true })],
        },
      ],
      relations: [
        { type: 'one-to-many', from: 'user', to: 'post' },
        { type: 'one-to-many', from: 'user', to: 'category' },
      ],
      enums: [{ name: 'Status', values: ['DRAFT', 'PUBLISHED'] }],
    }

    const diff = diffAIDiagrams(base, latest)

    expect(diff).toContain('+ Added table: category')
    expect(diff).toContain('- Removed table: post')
    expect(diff).toContain('+ Added fields to user: displayName')
    expect(diff).toContain('+ user -> category (one-to-many)')
    expect(diff).toContain('+ Status: DRAFT, PUBLISHED')
  })

  it('reports removed fields', () => {
    const latest: AIGeneratedDiagram = {
      ...structuredClone(base),
      tables: [
        {
          name: 'user',
          fields: [field('id', 'Int_autoinc', { pk: true, unique: true })],
        },
        postTable,
      ],
    }

    expect(diffAIDiagrams(base, latest)).toContain('- Removed fields from user: email')
  })

  it('reports modified field attributes', () => {
    const latest: AIGeneratedDiagram = {
      ...structuredClone(base),
      tables: [
        {
          name: 'user',
          fields: [
            field('id', 'Int_autoinc', { pk: true, unique: true }),
            field('email', 'String', { unique: false, nullable: true }),
          ],
        },
        postTable,
      ],
    }

    expect(diffAIDiagrams(base, latest)).toContain('~ Updated fields in user: email')
  })
})

describe('formatStreamedContent', () => {
  it('returns trimmed content unchanged for non-diagram stages', () => {
    expect(formatStreamedContent('  hello **world**  ', 'conversation_generation')).toBe(
      'hello **world**',
    )
  })

  it('returns an empty preview while streamed JSON is incomplete', () => {
    expect(formatStreamedContent('{"intent":"replace","tables":[{"name":"user"', 'diagram_generation')).toBe('')
  })

  it('renders a readable preview for complete streamed diagram JSON', () => {
    const content = JSON.stringify({
      intent: 'replace',
      message: 'Created a user table.',
      tables: [
        {
          name: 'user',
          fields: [
            { name: 'id', type: 'Int_autoinc', pk: true },
            { name: 'email', type: 'String', unique: true, nullable: false },
          ],
        },
      ],
      relations: [{ type: 'one-to-many', from: 'user', to: 'post' }],
      enums: [{ name: 'Role', values: ['USER', 'ADMIN'] }],
    })

    const preview = formatStreamedContent(`\`\`\`json\n${content}\n\`\`\``, 'diagram_generation')

    expect(preview).toContain('Design: Created a user table.')
    expect(preview).toContain('Tables (1):')
    expect(preview).toContain('- user:')
    expect(preview).toContain('  - id: Int (Auto Increment) [PK, Required]')
    expect(preview).toContain('  - email: String [Unique, Required]')
    expect(preview).toContain('- user -> post (one-to-many)')
    expect(preview).toContain('- Role: USER, ADMIN')
  })
})

describe('getStreamDesignStatus', () => {
  it('describes fields, tables, relations, and enums as JSON streams in', () => {
    expect(getStreamDesignStatus('{"tables":[{"name":"user","fields":[{"name":"email","type":"String"}]}]}'))
      .toBe('Creating field email for User table')
    expect(getStreamDesignStatus('{"tables":[{"name":"user","fields":[{"name":"email","type":"String"}]}]}', true))
      .toBe('Evaluating field email for User table')
    expect(getStreamDesignStatus('{"tables":[{"name":"user","fields":[]}]}')).toBe('Finalizing User table')
    expect(getStreamDesignStatus('{"relations":[{"from":"user","to":"post"}]}'))
      .toBe('Establishing one-to-many relationship between User and Post')
    expect(getStreamDesignStatus('{"relations":[]}')).toBe('Establishing relationships')
    expect(getStreamDesignStatus('{"enums":[]}')).toBe('Finalizing enum definitions')
    expect(getStreamDesignStatus('{"intent":"replace"}')).toBe('Designing tables and relationships')
    expect(getStreamDesignStatus('{"intent":"replace"}', true)).toBe('Evaluating design and relationships')
  })
})
