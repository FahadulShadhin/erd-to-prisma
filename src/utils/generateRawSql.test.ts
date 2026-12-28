import { describe, expect, it } from 'vitest'
import type { Edge, Node } from '@xyflow/react'
import type { Field } from '../types'
import { generateRawSql } from './generateRawSql'

function field(name: string, type: string, overrides: Partial<Field> = {}): Field {
  return {
    name,
    type,
    pk: false,
    fk: false,
    nullable: false,
    unique: false,
    ...overrides,
  }
}

function table(id: string, name: string, fields: Field[], extraData: Record<string, unknown> = {}): Node {
  return {
    id,
    position: { x: 0, y: 0 },
    data: { name, fields, ...extraData },
  }
}

function relation(source: string, target: string): Edge {
  return {
    id: `${source}-${target}`,
    source,
    target,
    data: { relationType: 'one-to-many' },
  }
}

describe('generateRawSql', () => {
  it('maps field types, keys, defaults, and unique constraints to PostgreSQL DDL', () => {
    const sql = generateRawSql(
      [
        table('1', 'user', [
          field('id', 'Int_autoinc', { pk: true, nullable: false, unique: true }),
          field('email', 'String', { unique: true }),
          field('nickname', 'String', { nullable: true }),
          field('age', 'Int', { nullable: true }),
          field('score', 'Float', { nullable: true }),
          field('active', 'Boolean'),
          field('created_at', 'DateTime', { nullable: true }),
          field('updated at', 'DateTime', { nullable: true }),
          field('payload', 'Json', { nullable: true }),
          field('avatar', 'Bytes', { nullable: true }),
          field('role', 'Role'),
        ]),
      ],
      [],
    )

    expect(sql).toBe(`CREATE TABLE "User" (
  "id" SERIAL NOT NULL,
  "email" TEXT NOT NULL,
  "nickname" TEXT NULL,
  "age" INTEGER NULL,
  "score" DOUBLE PRECISION NULL,
  "active" BOOLEAN NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT now(),
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT now(),
  "payload" JSONB NULL,
  "avatar" BYTEA NULL,
  "role" TEXT NOT NULL,
  CONSTRAINT "User_id_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "User_email_key" ON "User" ("email");
`)
  })

  it('emits indexes and foreign key constraints for one-to-many relations', () => {
    const sql = generateRawSql(
      [
        table('1', 'user', [field('id', 'Int_autoinc', { pk: true, nullable: false })]),
        table('2', 'post', [
          field('id', 'Int_autoinc', { pk: true, nullable: false }),
          field('title', 'String'),
          field('user_id', 'Int', { fk: true, index: true }),
        ]),
      ],
      [relation('1', '2')],
    )

    expect(sql).toBe(`CREATE TABLE "User" (
  "id" SERIAL NOT NULL,
  CONSTRAINT "User_id_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Post" (
  "id" SERIAL NOT NULL,
  "title" TEXT NOT NULL,
  "user_id" INTEGER NOT NULL,
  CONSTRAINT "Post_id_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "Post_user_id_idx" ON "Post" ("user_id");

ALTER TABLE "Post" ADD CONSTRAINT "Post_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User" ("id");
`)
  })

  it('adds a composite unique index and foreign key constraints for junction tables', () => {
    const sql = generateRawSql(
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
      [relation('1', '3'), relation('2', '3')],
    )

    expect(sql).toContain(`CREATE TABLE "ProductCategory" (
  "product_id" INTEGER NOT NULL,
  "category_id" INTEGER NOT NULL
);
`)
    expect(sql).toContain(
      'CREATE UNIQUE INDEX "ProductCategory_product_id_category_id_key" ON "ProductCategory" ("product_id", "category_id");',
    )
    expect(sql).toContain('CREATE INDEX "ProductCategory_product_id_idx" ON "ProductCategory" ("product_id");')
    expect(sql).toContain('CREATE INDEX "ProductCategory_category_id_idx" ON "ProductCategory" ("category_id");')
    expect(sql).toContain(
      'ALTER TABLE "ProductCategory" ADD CONSTRAINT "ProductCategory_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "Product" ("id");',
    )
    expect(sql).toContain(
      'ALTER TABLE "ProductCategory" ADD CONSTRAINT "ProductCategory_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "Category" ("id");',
    )
  })

  it('skips unique and regular indexes for primary keys and ignores unknown edges', () => {
    const sql = generateRawSql(
      [
        table('1', 'thing', [
          field('id', 'Int', { pk: true, nullable: false, unique: true, index: true }),
        ]),
      ],
      [relation('1', 'missing')],
    )

    expect(sql).toContain('CONSTRAINT "Thing_id_pkey" PRIMARY KEY ("id")')
    expect(sql).not.toContain('CREATE UNIQUE INDEX')
    expect(sql).not.toContain('CREATE INDEX')
    expect(sql).not.toContain('ALTER TABLE')
  })
})
