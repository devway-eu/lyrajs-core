import { after, before, describe, it } from "node:test"
import * as assert from "node:assert"

import mysql from "mysql2/promise"

import { primeAuthCache } from "./helpers/engines.ts"
import { enterTmpProject } from "./helpers/tmpProject.ts"

/**
 * MySQL 8's caching_sha2_password on a real server (F31, mysql2 >= 3.26): a user whose password the server hasn't
 * cached yet (as after a server restart) can't log in over plain TCP unless database.yaml allows the public key
 * retrieval or uses TLS; the error names LyraJS's settings. Each case uses its own new user, since a successful login
 * fills the cache. Servers without caching_sha2_password (MariaDB, MySQL 5.7) are skipped. Needs LYRA_TEST_DB_URLS,
 * e.g. LYRA_TEST_DB_URLS="mysql://root:test@127.0.0.1:33080". socket_path can't be reached from the host (container).
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any

const urls = (process.env.LYRA_TEST_DB_URLS || "")
  .split(",")
  .map((u) => u.trim())
  .filter(Boolean)

let leave: () => void
let createDatabasePool: (options: Any, config: Any) => Any

if (urls.length > 0) {
  before(async () => {
    leave = enterTmpProject()
    ;({ createDatabasePool } = await import("../src/orm/connectionOptions.ts"))
  })
  after(() => leave?.())
}

for (const url of urls) {
  describe(`MySQL 8 authentication on ${url.replace(/\/\/[^@]*@/, "//")}`, () => {
    const { hostname, port } = new URL(url)
    const users: string[] = []
    let admin: Any
    let supported = false

    before(async () => {
      await primeAuthCache(url)
      admin = await mysql.createConnection(url)
      const [rows] = await admin.query(
        "SELECT PLUGIN_STATUS AS status FROM information_schema.PLUGINS WHERE PLUGIN_NAME = 'caching_sha2_password'"
      )
      supported = rows[0]?.status === "ACTIVE"
    })

    after(async () => {
      for (const user of users) await admin.query(`DROP USER IF EXISTS '${user}'@'%'`)
      await admin?.end()
    })

    /** A new user the server has never authenticated: nothing cached */
    const freshUser = async () => {
      const user = `lyra_auth_${Math.random().toString(36).slice(2, 10)}`
      users.push(user)
      await admin.query(`CREATE USER '${user}'@'%' IDENTIFIED WITH caching_sha2_password BY 'secret-pw'`)
      return user
    }

    const connectAs = async (user: string, config: Record<string, unknown>) => {
      const pool = createDatabasePool(
        { host: hostname, port: Number(port), user, password: "secret-pw", connectionLimit: 1 },
        config
      )
      try {
        const [rows] = await pool.query("SHOW SESSION STATUS LIKE 'Ssl_cipher'")
        return rows[0]?.Value as string
      } finally {
        await pool.end()
      }
    }

    it("refused by default, with an error naming socket_path, ssl and allow_public_key_retrieval", async (t) => {
      if (!supported) return t.skip("no caching_sha2_password")
      const user = await freshUser()
      await assert.rejects(
        () => connectAs(user, {}),
        (error: Any) => {
          assert.strictEqual(error.code, "PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED")
          for (const key of ["socket_path", "ssl", "allow_public_key_retrieval"]) {
            assert.match(error.message, new RegExp(key))
          }
          return true
        }
      )
    })

    it('allow_public_key_retrieval: "true" logs in over plain TCP', async (t) => {
      if (!supported) return t.skip("no caching_sha2_password")
      const user = await freshUser()
      assert.strictEqual(await connectAs(user, { allow_public_key_retrieval: "true" }), "")
    })

    it("ssl logs in over TLS; certificates are checked unless reject_unauthorized is false", async (t) => {
      if (!supported) return t.skip("no caching_sha2_password")
      // The container's certificate is self-signed: refused while checked
      const checked = await freshUser()
      await assert.rejects(() => connectAs(checked, { ssl: true }), /self-signed|certificate/i)
      const cipher = await connectAs(await freshUser(), { ssl: { reject_unauthorized: "false" } })
      assert.ok(cipher, "a TLS cipher")
    })
  })
}

if (urls.length === 0) {
  describe("MySQL 8 authentication", () => {
    it("skipped: set LYRA_TEST_DB_URLS to run it against MySQL 8", { skip: true }, () => {})
  })
}
