import { after, before, describe, it } from "node:test"
import * as assert from "node:assert"
import fs from "node:fs"
import path from "node:path"

import { primeAuthCacheBefore } from "./helpers/engines.ts"
import { enterTmpProject } from "./helpers/tmpProject.ts"

/**
 * pool_size on real servers: the pool never opens more connections than configured. Skipped unless LYRA_TEST_DB_URLS
 * lists servers (comma separated), e.g.
 *   LYRA_TEST_DB_URLS="mysql://root:test@127.0.0.1:33080,mysql://root:test@127.0.0.1:33114"
 */

const urls = (process.env.LYRA_TEST_DB_URLS || "")
  .split(",")
  .map((u) => u.trim())
  .filter(Boolean)

let leave: () => void
let copy = 0

primeAuthCacheBefore(urls)

if (urls.length > 0) {
  before(() => {
    leave = enterTmpProject()
  })
  after(() => {
    delete process.env.DB_POOL_SIZE
    leave?.()
  })
}

for (const url of urls) {
  describe(`pool_size on ${url.replace(/\/\/[^@]*@/, "//")}`, () => {
    it("5 concurrent queries with DB_POOL_SIZE=3 use 3 connections", async () => {
      const { hostname, port, username, password } = new URL(url)
      fs.writeFileSync(
        path.join(process.cwd(), "config", "database.yaml"),
        `database:\n  host: "${hostname}"\n  port: "${port}"\n  user: "${decodeURIComponent(username)}"\n` +
          `  password: "${decodeURIComponent(password)}"\n  name: "mysql"\n  pool_size: "%env(DB_POOL_SIZE)%"\n`
      )
      process.env.DB_POOL_SIZE = "3"
      const { db } = await import(`../src/orm/Database.ts?copy=${++copy}`)
      try {
        const results = await Promise.all(
          Array.from({ length: 5 }, () => db.query("SELECT CONNECTION_ID() AS id, SLEEP(0.3) AS s"))
        )
        const ids = new Set(results.map(([rows]: [{ id: number }[]]) => rows[0].id))
        assert.strictEqual(ids.size, 3)
      } finally {
        await db.end()
      }
    })
  })
}
