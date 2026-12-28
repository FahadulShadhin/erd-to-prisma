import { describe, expect, it } from 'vitest'
import type { AIGeneratedDiagram, Field } from '../../src/types'
import { generatePrismaSchemaFromAIDiagram as generateOnClient } from '../../src/utils/aiDiagram'
import { generatePrismaSchemaFromAIDiagram as generateOnServer } from '../src/ai/prisma-schema.js'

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

const fixtures: { name: string; diagram: AIGeneratedDiagram }[] = [
  {
    name: 'tables, enum defaults, indexes, and timestamps',
    diagram: {
      tables: [
        {
          name: 'user',
          fields: [
            field('id', 'String_uuid', { pk: true, unique: true }),
            field('email', 'String', { unique: true }),
            field('role', 'Role'),
            field('created_at', 'DateTime', { nullable: true }),
            field('updated at', 'DateTime', { nullable: true }),
            field('bio', 'String', { nullable: true, index: true }),
          ],
        },
        {
          name: 'post',
          fields: [
            field('id', 'Int_autoinc', { pk: true, unique: true }),
            field('title', 'String', { index: true }),
            field('author_id', 'String'),
          ],
        },
      ],
      relations: [{ type: 'one-to-many', from: 'user', to: 'post' }],
      enums: [
        { name: 'Role', values: ['USER', 'ADMIN'] },
        { name: 'Unused', values: ['ONE'] },
      ],
    },
  },
  {
    name: 'one-to-one relations, cud keys, and name collisions',
    diagram: {
      tables: [
        {
          name: 'account',
          fields: [
            field('id', 'String_cuid', { pk: true, unique: true }),
            field('profile', 'String'),
          ],
        },
        {
          name: 'profile',
          fields: [
            field('id', 'Int', { pk: true, unique: true }),
            field('account_id', 'Int', { nullable: true }),
            field('account_id_fk', 'String', { nullable: true }),
          ],
        },
      ],
      relations: [{ type: 'one-to-one', from: 'account', to: 'profile' }],
      enums: [],
    },
  },
  {
    name: 'explicit junction tables with foreign key fields',
    diagram: {
      tables: [
        {
          name: 'student',
          fields: [
            field('id', 'Int_autoinc', { pk: true, unique: true }),
            field('name', 'String'),
          ],
        },
        {
          name: 'course',
          fields: [
            field('id', 'Int_autoinc', { pk: true, unique: true }),
            field('title', 'String'),
          ],
        },
        {
          name: 'enrollment',
          fields: [
            field('id', 'Int_autoinc', { pk: true, unique: true }),
            field('student_id', 'Int'),
            field('course_id', 'Int'),
            field('enrolled_at', 'DateTime', { nullable: true }),
          ],
        },
      ],
      relations: [
        { type: 'one-to-many', from: 'student', to: 'enrollment' },
        { type: 'one-to-many', from: 'course', to: 'enrollment' },
      ],
      enums: [],
    },
  },
  {
    name: 'duplicate timestamp fields and reserved names',
    diagram: {
      tables: [
        {
          name: 'audit',
          fields: [
            field('id', 'Int_autoinc', { pk: true, unique: true }),
            field('createdAt', 'String'),
            field('created_at', 'DateTime'),
            field('updatedAt', 'String'),
            field('updated_at', 'DateTime'),
          ],
        },
      ],
      relations: [],
      enums: [],
    },
  },
]

describe('AI Prisma schema generator parity', () => {
  it.each(fixtures)('matches the client generator for $name', ({ diagram }) => {
    expect(generateOnServer(diagram)).toBe(generateOnClient(diagram))
  })
})
