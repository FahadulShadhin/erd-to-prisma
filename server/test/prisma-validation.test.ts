import { describe, expect, it } from 'vitest'
import type { Edge, Node } from '@xyflow/react'
import { validatePrismaSchema } from '../src/ai/capabilities/validate-prisma-schema.js'
import { generatePrismaSchema } from '../../src/utils/generatePrisma'

const minimalSchema = `generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

model User {
  id    Int    @id @default(autoincrement())
  email String @unique
}
`

describe('validatePrismaSchema', () => {
  it('accepts a valid Prisma schema', async () => {
    await expect(validatePrismaSchema(minimalSchema)).resolves.toEqual({ valid: true, errors: [] })
  })

  it('returns sanitized validation errors for an invalid schema', async () => {
    const result = await validatePrismaSchema(minimalSchema.replace('@id', '@idx'))

    expect(result.valid).toBe(false)
    expect(result.errors.length).toBeGreaterThan(0)
    expect(result.errors.join('\n')).not.toContain('erd-to-prisma-validate-')
    expect(result.errors.join('\n').length).toBeLessThanOrEqual(4000)
  })

  it('validates a schema generated from a diagram with relations, enums, and timestamps', async () => {
    const nodes: Node[] = [
      {
        id: '1',
        position: { x: 0, y: 0 },
        data: {
          name: 'user',
          fields: [
            { name: 'id', type: 'String_uuid', pk: true, fk: false, nullable: false, unique: true },
            { name: 'email', type: 'String', pk: false, fk: false, nullable: false, unique: true, index: true },
            { name: 'role', type: 'Role', pk: false, fk: false, nullable: false, unique: false },
            { name: 'created_at', type: 'DateTime', pk: false, fk: false, nullable: true, unique: false },
          ],
        },
      },
      {
        id: '2',
        position: { x: 0, y: 0 },
        data: {
          name: 'post',
          fields: [
            { name: 'id', type: 'Int_autoinc', pk: true, fk: false, nullable: false, unique: true },
            { name: 'title', type: 'String', pk: false, fk: false, nullable: false, unique: false, index: true },
            { name: 'updated at', type: 'DateTime', pk: false, fk: false, nullable: true, unique: false },
          ],
        },
      },
      {
        id: '3',
        position: { x: 0, y: 0 },
        data: {
          name: 'profile',
          fields: [
            { name: 'id', type: 'Int_autoinc', pk: true, fk: false, nullable: false, unique: true },
            { name: 'bio', type: 'String', pk: false, fk: false, nullable: true, unique: false },
          ],
        },
      },
    ]
    const edges: Edge[] = [
      { id: 'e1', source: '1', target: '2', data: { relationType: 'one-to-many' } },
      { id: 'e2', source: '1', target: '3', data: { relationType: 'one-to-one' } },
    ]

    const schema = generatePrismaSchema(nodes, edges, [{ name: 'Role', values: ['USER', 'ADMIN'] }])

    await expect(validatePrismaSchema(schema)).resolves.toEqual({ valid: true, errors: [] })
  })
})
