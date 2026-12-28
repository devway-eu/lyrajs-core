import fs from "node:fs"
import os from "node:os"
import path from "node:path"

/**
 * Database stand-in for ORM tests: no server, `db.query` records each call and answers `[nextRows, []]`.
 * `Database.ts` reads `config/database.yaml` from the working directory when imported, so the modules are
 * imported from a temporary project folder.
 */

export type Call = { sql: string; params: unknown[] }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any

export const fakeDb = {
  calls: [] as Call[],
  nextRows: [] as unknown[],
  /** Field packets answered with the rows (mysql2's second element), e.g. [{ name: "settings", columnType: 245 }] */
  nextFields: [] as unknown[],
  /** Scripted answers: return the result's first element (rows or write result), or throw; undefined: nextRows */
  handler: null as null | ((sql: string, params: unknown[]) => unknown),
  reset() {
    this.calls = []
    this.nextRows = []
    this.nextFields = []
    this.handler = null
  },
  lastSql() {
    return this.calls[this.calls.length - 1]?.sql
  },
  lastParams() {
    return this.calls[this.calls.length - 1]?.params
  }
}

let originalCwd = ""
let tmpDir = ""
let db: Any
let originalQuery: Any

/** Creates the temporary project, imports Database and replaces db.query; call it in before() */
export async function setupFakeDb(): Promise<void> {
  originalCwd = process.cwd()
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lyra-orm-test-"))
  fs.mkdirSync(path.join(tmpDir, "config"))
  fs.writeFileSync(
    path.join(tmpDir, "config", "database.yaml"),
    'database:\n  host: "localhost"\n  port: "3306"\n  user: "test"\n  password: "test"\n  name: "test"\n'
  )
  process.chdir(tmpDir)

  const database = await import("../../src/orm/Database.ts")
  db = database.db
  originalQuery = db.query
  db.query = async (sql: string, params: unknown[]) => {
    fakeDb.calls.push({ sql, params })
    if (fakeDb.handler) {
      const result = fakeDb.handler(sql, params)
      if (result !== undefined) return [result, fakeDb.nextFields]
    }
    return [fakeDb.nextRows, fakeDb.nextFields]
  }
}

/** Restores db.query, closes the pool and removes the temporary project; call it in after() */
export async function teardownFakeDb(): Promise<void> {
  if (db) {
    db.query = originalQuery
    await db.end()
  }
  if (originalCwd) process.chdir(originalCwd)
  if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true })
}
