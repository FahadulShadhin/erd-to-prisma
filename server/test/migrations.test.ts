import { readdir, readFile } from 'node:fs/promises'
import type { PoolClient } from 'pg'
import { describe, expect, it, vi } from 'vitest'
import { applyMigrations, migrations } from '../src/migrations.js'

interface RecordedQuery {
  sql: string
  values: unknown[] | undefined
}

function createFakeClient(options: { applied?: Iterable<string>; failOn?: string } = {}) {
  const applied = new Set(options.applied)
  const queries: RecordedQuery[] = []
  const query = vi.fn(async (sql: string, values?: unknown[]) => {
    queries.push({ sql, values })

    if (sql === 'SELECT name FROM schema_migrations WHERE name = $1') {
      const name = values?.[0]
      return { rows: typeof name === 'string' && applied.has(name) ? [{ name }] : [] }
    }

    if (sql === 'INSERT INTO schema_migrations (name) VALUES ($1)') {
      const name = values?.[0]
      if (typeof name === 'string') {
        applied.add(name)
      }
      return { rows: [] }
    }

    if (options.failOn && sql.includes(options.failOn)) {
      throw new Error('migration failed')
    }

    return { rows: [] }
  })

  return {
    client: { query } as unknown as PoolClient,
    queries,
    applied,
  }
}

describe('database migrations', () => {
  it('registers every SQL migration file in order', async () => {
    const files = await readdir(new URL('../migrations/', import.meta.url))
    const expectedNames = files
      .filter((file) => file.endsWith('.sql'))
      .sort()
      .map((file) => file.slice(0, -'.sql'.length))

    expect(migrations.map((migration) => migration.name)).toEqual(expectedNames)
  })

  it('acquires the migration lock, applies pending migrations in order, and records them', async () => {
    const { client, queries, applied } = createFakeClient()
    await applyMigrations(client)

    const sql = queries.map((entry) => entry.sql)
    expect(sql.slice(0, 2)).toEqual(['BEGIN', 'SELECT pg_advisory_xact_lock($1)'])
    expect(sql[2]).toContain('CREATE TABLE IF NOT EXISTS schema_migrations')
    expect(sql.at(-1)).toBe('COMMIT')
    expect(sql).not.toContain('ROLLBACK')

    const migrationSql = await Promise.all(migrations.map((migration) => readFile(migration.path, 'utf8')))
    const expectedStatements = migrationSql.flatMap((sql) => [
      'SELECT name FROM schema_migrations WHERE name = $1',
      sql,
      'INSERT INTO schema_migrations (name) VALUES ($1)',
    ])
    expect(sql.slice(3, -1)).toEqual(expectedStatements)
    expect([...applied]).toEqual(migrations.map((migration) => migration.name))
  })

  it('skips migrations that are already recorded', async () => {
    const migrationNames = migrations.map((migration) => migration.name)
    const { client, queries } = createFakeClient({ applied: migrationNames })
    await applyMigrations(client)

    const sql = queries.map((entry) => entry.sql)
    expect(sql.slice(0, 2)).toEqual(['BEGIN', 'SELECT pg_advisory_xact_lock($1)'])
    expect(sql.at(-1)).toBe('COMMIT')
    expect(sql.filter((statement) => statement === 'SELECT name FROM schema_migrations WHERE name = $1')).toHaveLength(
      migrations.length,
    )
    expect(sql).not.toContain('INSERT INTO schema_migrations (name) VALUES ($1)')
    expect(queries).toHaveLength(3 + migrations.length + 1)
  })

  it('rolls back and rethrows when a migration fails', async () => {
    const { client, queries, applied } = createFakeClient({ failOn: 'CREATE TABLE users' })

    await expect(applyMigrations(client)).rejects.toThrow('migration failed')

    const sql = queries.map((entry) => entry.sql)
    expect(sql.at(-1)).toBe('ROLLBACK')
    expect(sql).not.toContain('COMMIT')
    expect(sql).not.toContain('INSERT INTO schema_migrations (name) VALUES ($1)')
    expect([...applied]).toEqual([])
  })
})
