import type { PoolClient } from 'pg'
import { pool } from './db/pool.js'
import { applyMigrations } from './migrations.js'

async function runMigration(): Promise<void> {
  let client: PoolClient | undefined

  try {
    client = await pool.connect()
    await applyMigrations(client)
  } finally {
    client?.release()
    await pool.end()
  }
}

void runMigration()
  .then(() => {
    console.info('Database migrations are up to date.')
  })
  .catch((error: unknown) => {
    const errorName = error instanceof Error ? error.name : 'UnknownError'
    console.error(
      `Database migration failed (${errorName}). Check the server configuration and database availability.`,
    )
    process.exitCode = 1
  })
