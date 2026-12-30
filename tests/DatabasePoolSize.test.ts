import { after, before, describe, it } from "node:test"
import * as assert from "node:assert"
import fs from "node:fs"
import path from "node:path"

import { enterTmpProject } from "./helpers/tmpProject.ts"

/**
 * Pool size from database.yaml (`pool_size: "%env(DB_POOL_SIZE)%"`): 10 when missing or empty (an unset env variable
 * reads as ""), a positive integer otherwise; anything else stops the app at startup with an error naming pool_size.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any

let leave: () => void
let resolvePoolSize: (value: unknown) => number
const pools: Any[] = []

const writeDatabaseYaml = (poolLine: string) =>
  fs.writeFileSync(
    path.join(process.cwd(), "config", "database.yaml"),
    'database:\n  host: "localhost"\n  port: "3306"\n  user: "test"\n  password: "test"\n  name: "test"\n' + poolLine
  )

// A fresh copy of the module each time: it creates its pool from the config when imported
let copy = 0
const importDatabase = async () => {
  const module = await import(`../src/orm/Database.ts?copy=${++copy}`)
  pools.push(module.db)
  return module
}

before(() => {
  leave = enterTmpProject()
})

after(async () => {
  for (const pool of pools) await pool.end()
  delete process.env.DB_POOL_SIZE
  leave?.()
})

describe("resolvePoolSize", () => {
  before(async () => {
    ;({ resolvePoolSize } = await importDatabase())
  })

  it("defaults to 10 when missing or empty", () => {
    assert.strictEqual(resolvePoolSize(undefined), 10)
    assert.strictEqual(resolvePoolSize(null), 10)
    assert.strictEqual(resolvePoolSize(""), 10)
    assert.strictEqual(resolvePoolSize("   "), 10)
  })

  it("accepts a positive integer, as a string from the env or a YAML number", () => {
    assert.strictEqual(resolvePoolSize("30"), 30)
    assert.strictEqual(resolvePoolSize(" 30 "), 30)
    assert.strictEqual(resolvePoolSize(30), 30)
    assert.strictEqual(resolvePoolSize("1"), 1)
  })

  for (const value of ["0", "-3", "2.5", "30x", "abc", "1e2", "0x10", 0, -1, 2.5, Number.NaN, true, {}]) {
    it(`refuses ${JSON.stringify(value)} with an error naming pool_size`, () => {
      assert.throws(() => resolvePoolSize(value), /database\.pool_size must be a positive integer/)
    })
  }
})

describe("the pool created at import", () => {
  it("uses 10 when pool_size isn't in database.yaml", async () => {
    writeDatabaseYaml("")
    const { db } = await importDatabase()
    assert.strictEqual(db.pool.config.connectionLimit, 10)
  })

  it("uses 10 when DB_POOL_SIZE is unset", async () => {
    delete process.env.DB_POOL_SIZE
    writeDatabaseYaml('  pool_size: "%env(DB_POOL_SIZE)%"\n')
    const { db } = await importDatabase()
    assert.strictEqual(db.pool.config.connectionLimit, 10)
  })

  it("uses DB_POOL_SIZE from the env", async () => {
    process.env.DB_POOL_SIZE = "30"
    writeDatabaseYaml('  pool_size: "%env(DB_POOL_SIZE)%"\n')
    const { db } = await importDatabase()
    assert.strictEqual(db.pool.config.connectionLimit, 30)
  })

  it("refuses an invalid DB_POOL_SIZE at import (startup)", async () => {
    process.env.DB_POOL_SIZE = "thirty"
    writeDatabaseYaml('  pool_size: "%env(DB_POOL_SIZE)%"\n')
    await assert.rejects(
      () => import(`../src/orm/Database.ts?copy=${++copy}`),
      /database\.pool_size must be a positive integer \(got "thirty"\)/
    )
  })
})
