import { describe, expect, it } from 'vitest'
import type { Edge, Node } from '@xyflow/react'
import type { Field } from '../types'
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

function table(
  id: string,
  name: string,
  fields: Field[],
  extraData: Record<string, unknown> = {},
): Node {
  return {
    id,
    position: { x: 0, y: 0 },
    data: { name, fields, ...extraData },
  }
}

function relation(
  source: string,
  target: string,
  relationType: 'one-to-one' | 'one-to-many' | 'many-to-many' = 'one-to-many',
): Edge {
  return {
    id: `${source}-${target}`,
    source,
    target,
    data: { relationType },
  }
}

describe('generatePrismaSchema', () => {
  it('generates a minimal schema with a PostgreSQL datasource', () => {
    const schema = generatePrismaSchema(
      [
        table('1', 'user', [
          field('id', 'Int_autoinc', { pk: true, nullable: false, unique: true }),
          field('email', 'String', { unique: true }),
        ]),
      ],
      [],
    )

    expect(schema).toBe(`generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

model User {
  id Int @id @default(autoincrement())
  email String @unique
}
`)
  })

  it('supports the selected datasource provider', () => {
    expect(generatePrismaSchema([], [], [], 'mysql')).toContain('provider = "mysql"')
  })

  it('maps primary key strategies to Prisma defaults', () => {
    const schema = generatePrismaSchema(
      [
        table('1', 'account', [
          field('id', 'String_uuid', { pk: true, nullable: false }),
          field('handle', 'String_cuid', { pk: true, nullable: false }),
          field('legacyId', 'Int', { pk: true, nullable: false }),
        ]),
      ],
      [],
    )

    expect(schema).toContain('id String @id @default(uuid())')
    expect(schema).toContain('handle String @id @default(cuid())')
    expect(schema).toContain('legacyId Int @id')
  })

  it('includes only referenced enums and sets the first enum value as the default', () => {
    const schema = generatePrismaSchema(
      [
        table('1', 'user', [
          field('id', 'Int_autoinc', { pk: true, nullable: false }),
          field('role', 'Role'),
          field('nickname', 'String', { nullable: true }),
        ]),
      ],
      [],
      [
        { name: 'Role', values: ['USER', 'ADMIN'] },
        { name: 'Unused', values: ['A', 'B'] },
      ],
    )

    expect(schema).toContain(`enum Role {
  USER
  ADMIN
}
`)
    expect(schema).not.toContain('enum Unused')
    expect(schema).toContain('  role Role @default(USER)')
    expect(schema).toContain('  nickname String?')
  })

  it('normalizes createdAt and updatedAt DateTime fields', () => {
    const schema = generatePrismaSchema(
      [
        table('1', 'post', [
          field('id', 'Int_autoinc', { pk: true, nullable: false }),
          field('created_at', 'DateTime', { nullable: true }),
          field('updated at', 'DateTime', { nullable: true }),
        ]),
      ],
      [],
    )

    expect(schema).toContain('  createdAt DateTime? @default(now())')
    expect(schema).toContain('  updatedAt DateTime? @default(now()) @updatedAt')
    expect(schema).not.toContain('created_at')
    expect(schema).not.toContain('updated at')
  })

  it('keeps primary key timestamps untouched', () => {
    const schema = generatePrismaSchema(
      [
        table('1', 'event', [
          field('createdAt', 'DateTime', { pk: true, nullable: false }),
        ]),
      ],
      [],
    )

    expect(schema).toContain('  createdAt DateTime @id')
    expect(schema).not.toContain('@default(now())')
  })

  it('avoids duplicating createdAt when a field with that name already exists', () => {
    const schema = generatePrismaSchema(
      [
        table('1', 'post', [
          field('id', 'Int_autoinc', { pk: true, nullable: false }),
          field('createdAt', 'String'),
          field('created_at', 'DateTime'),
        ]),
      ],
      [],
    )

    expect(schema).toContain('  createdAt String')
    expect(schema).toContain('  created_at DateTime? @default(now())')
  })

  it('applies unique and index rules without redundant indexes', () => {
    const schema = generatePrismaSchema(
      [
        table('1', 'article', [
          field('id', 'Int_autoinc', { pk: true, nullable: false, index: true }),
          field('slug', 'String', { unique: true, index: true }),
          field('title', 'String', { index: true }),
          field('views', 'Int'),
        ]),
      ],
      [],
    )

    expect(schema).toContain('slug String @unique')
    expect(schema).toContain('@@index([title])')
    expect(schema).not.toContain('@@index([id])')
    expect(schema).not.toContain('@@index([slug])')
    expect(schema).toContain(`model Article {
  id Int @id @default(autoincrement())
  slug String @unique
  title String
  views Int
  @@index([title])
}
`)
  })

  it('generates one-to-many relations with foreign key, index, and inverse fields', () => {
    const schema = generatePrismaSchema(
      [
        table('1', 'user', [field('id', 'Int_autoinc', { pk: true, nullable: false })]),
        table('2', 'post', [
          field('id', 'Int_autoinc', { pk: true, nullable: false }),
          field('title', 'String'),
        ]),
      ],
      [relation('1', '2', 'one-to-many')],
    )

    expect(schema).toContain(`model User {
  id Int @id @default(autoincrement())
  posts Post[]
}
`)
    expect(schema).toContain(`model Post {
  id Int @id @default(autoincrement())
  title String
  user_id Int
  user User @relation(fields: [user_id], references: [id])
  @@index([user_id])
}
`)
  })

  it('reuses an existing foreign key field and aligns its type with the primary key', () => {
    const schema = generatePrismaSchema(
      [
        table('1', 'user', [field('id', 'String_uuid', { pk: true, nullable: false })]),
        table('2', 'session', [
          field('id', 'Int_autoinc', { pk: true, nullable: false }),
          field('user_id', 'Int'),
        ]),
      ],
      [relation('1', '2', 'one-to-many')],
    )

    expect(schema).toContain('  user_id String')
    expect(schema).toContain('  user User @relation(fields: [user_id], references: [id])')
    expect(schema.match(/user_id/g)).toHaveLength(2)
  })

  it('generates a one-to-one relation with a unique foreign key', () => {
    const schema = generatePrismaSchema(
      [
        table('1', 'user', [field('id', 'Int_autoinc', { pk: true, nullable: false })]),
        table('2', 'profile', [
          field('id', 'Int_autoinc', { pk: true, nullable: false }),
          field('bio', 'String', { nullable: true }),
        ]),
      ],
      [relation('1', '2', 'one-to-one')],
    )

    expect(schema).toContain(`model Profile {
  id Int @id @default(autoincrement())
  bio String?
  user_id Int @unique
  user User @relation(fields: [user_id], references: [id])
}
`)
    expect(schema).toContain(`model User {
  id Int @id @default(autoincrement())
  profile Profile?
}
`)
  })

  it('keeps many-to-many edges working when both sides use implicit list relations', () => {
    const schema = generatePrismaSchema(
      [
        table('1', 'post', [field('id', 'Int_autoinc', { pk: true, nullable: false })]),
        table('2', 'tag', [field('id', 'Int_autoinc', { pk: true, nullable: false })]),
      ],
      [relation('1', '2', 'many-to-many')],
    )

    expect(schema).toContain('  tags Tag[]')
    expect(schema).toContain('  posts Post[]')
  })

  it('derives junction table constraints and reuses junction foreign keys', () => {
    const schema = generatePrismaSchema(
      [
        table('1', 'product', [field('id', 'Int_autoinc', { pk: true, nullable: false })]),
        table('2', 'category', [field('id', 'Int_autoinc', { pk: true, nullable: false })]),
        table(
          '3',
          'ProductCategory',
          [
            field('product_id', 'Int', { fk: true }),
            field('category_id', 'Int', { fk: true }),
          ],
          { junctionTable: true },
        ),
      ],
      [relation('1', '3', 'one-to-many'), relation('2', '3', 'one-to-many')],
    )

    expect(schema).toContain(`model ProductCategory {
  product_id Int
  category_id Int
  product Product @relation(fields: [product_id], references: [id])
  category Category @relation(fields: [category_id], references: [id])
  @@unique([product_id, category_id])
  @@index([product_id])
  @@index([category_id])
}
`)
    expect(schema).toContain(`model Product {
  id Int @id @default(autoincrement())
  ProductCategories ProductCategory[]
}
`)
    expect(schema).toContain(`model Category {
  id Int @id @default(autoincrement())
  ProductCategories ProductCategory[]
}
`)
  })

  it('allocates collision-free relation field names', () => {
    const schema = generatePrismaSchema(
      [
        table('1', 'user', [
          field('id', 'Int_autoinc', { pk: true, nullable: false }),
          field('posts', 'String'),
        ]),
        table('2', 'post', [field('id', 'Int_autoinc', { pk: true, nullable: false })]),
      ],
      [relation('1', '2', 'one-to-many')],
    )

    expect(schema).toContain('  posts String')
    expect(schema).toContain('  posts_relation Post[]')
  })

  it('pluralizes inverse relation names deterministically', () => {
    const schema = generatePrismaSchema(
      [
        table('1', 'user', [field('id', 'Int_autoinc', { pk: true, nullable: false })]),
        table('2', 'category', [field('id', 'Int_autoinc', { pk: true, nullable: false })]),
      ],
      [relation('1', '2', 'one-to-many')],
    )

    expect(schema).toContain('  categories Category[]')
  })

  it('ignores edges that reference missing nodes', () => {
    const schema = generatePrismaSchema(
      [table('1', 'user', [field('id', 'Int_autoinc', { pk: true, nullable: false })])],
      [relation('1', 'missing', 'one-to-many')],
    )

    expect(schema).toContain('model User')
    expect(schema).not.toContain('@relation')
  })
})
