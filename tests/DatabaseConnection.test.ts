import { after, before, describe, it } from "node:test"
import * as assert from "node:assert"
import fs from "node:fs"
import path from "node:path"

import { enterTmpProject } from "./helpers/tmpProject.ts"

/**
 * How the app reaches the database (F31, mysql2 >= 3.26): socket_path, ssl and allow_public_key_retrieval in
 * database.yaml. mysql2 now refuses to fetch MySQL 8's RSA public key (caching_sha2_password) over a plain TCP
 * connection, so after a MySQL 8 restart the first connections fail unless the app connects through a socket, over
 * TLS, or explicitly allows the key retrieval. Wrong values stop the app at startup, as pool_size does.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any

let leave: () => void
let resolveConnectionOptions: (config: Record<string, unknown>) => Any
let addConnectionHint: (error: unknown) => unknown
const pools: Any[] = []

const writeDatabaseYaml = (extra: string) =>
  fs.writeFileSync(
    path.join(process.cwd(), "config", "database.yaml"),
    'database:\n  host: "localhost"\n  port: "3306"\n  user: "test"\n  password: "test"\n  name: "test"\n' + extra
  )

let copy = 0
const importDatabase = async () => {
  const module = await import(`../src/orm/Database.ts?copy=${++copy}`)
  pools.push(module.db)
  return module
}

before(async () => {
  leave = enterTmpProject()
  ;({ resolveConnectionOptions, addConnectionHint } = await import("../src/orm/connectionOptions.ts"))
})

after(async () => {
  for (const pool of pools) await pool.end()
  for (const name of ["DB_SOCKET_PATH", "DB_SSL", "DB_ALLOW_PUBLIC_KEY_RETRIEVAL"]) delete process.env[name]
  leave?.()
})

describe("resolveConnectionOptions", () => {
  it("adds nothing when the keys are missing or empty (unset env variables)", () => {
    assert.deepStrictEqual(resolveConnectionOptions({}), {})
    assert.deepStrictEqual(resolveConnectionOptions({ socket_path: "", ssl: "", allow_public_key_retrieval: "" }), {})
    assert.deepStrictEqual(
      resolveConnectionOptions({ socket_path: "  ", ssl: false, allow_public_key_retrieval: false }),
      {}
    )
    assert.deepStrictEqual(resolveConnectionOptions({ ssl: "false", allow_public_key_retrieval: "false" }), {})
  })

  it("socket_path → socketPath (trimmed)", () => {
    assert.deepStrictEqual(resolveConnectionOptions({ socket_path: " /var/run/mysqld/mysqld.sock " }), {
      socketPath: "/var/run/mysqld/mysqld.sock"
    })
  })

  it('allow_public_key_retrieval: true or "true" (from the env)', () => {
    assert.deepStrictEqual(resolveConnectionOptions({ allow_public_key_retrieval: true }), {
      allowPublicKeyRetrieval: true
    })
    assert.deepStrictEqual(resolveConnectionOptions({ allow_public_key_retrieval: "true" }), {
      allowPublicKeyRetrieval: true
    })
  })

  it('ssl: true or "true" → TLS checked against Node\'s trusted CAs', () => {
    assert.deepStrictEqual(resolveConnectionOptions({ ssl: true }), { ssl: { rejectUnauthorized: true } })
    assert.deepStrictEqual(resolveConnectionOptions({ ssl: "true" }), { ssl: { rejectUnauthorized: true } })
  })

  it("ssl: { ca, reject_unauthorized }: the CA file read from the project, checks off only when asked", () => {
    fs.writeFileSync(path.join(process.cwd(), "config", "db-ca.pem"), "-----BEGIN CERTIFICATE-----\nx\n")
    const options = resolveConnectionOptions({ ssl: { ca: "config/db-ca.pem" } })
    assert.deepStrictEqual(options, {
      ssl: { ca: "-----BEGIN CERTIFICATE-----\nx\n", rejectUnauthorized: true }
    })
    assert.deepStrictEqual(resolveConnectionOptions({ ssl: { reject_unauthorized: "false" } }), {
      ssl: { rejectUnauthorized: false }
    })
    assert.deepStrictEqual(resolveConnectionOptions({ ssl: { ca: "", reject_unauthorized: "" } }), {
      ssl: { rejectUnauthorized: true }
    })
  })

  const refused: [string, Record<string, unknown>, RegExp][] = [
    ["socket_path not a string", { socket_path: 3306 }, /database\.socket_path must be a path/],
    [
      "allow_public_key_retrieval: yes",
      { allow_public_key_retrieval: "yes" },
      /database\.allow_public_key_retrieval must be true or false \(got "yes"\)/
    ],
    [
      "allow_public_key_retrieval: 1",
      { allow_public_key_retrieval: 1 },
      /database\.allow_public_key_retrieval must be true or false/
    ],
    ["ssl: on", { ssl: "on" }, /database\.ssl must be true, false or \{ ca, reject_unauthorized \} \(got "on"\)/],
    ["ssl: unknown key", { ssl: { cert: "x" } }, /database\.ssl: unknown key "cert"/],
    [
      "ssl.reject_unauthorized: no",
      { ssl: { reject_unauthorized: "no" } },
      /database\.ssl\.reject_unauthorized must be true or false/
    ],
    ["ssl.ca missing file", { ssl: { ca: "config/missing.pem" } }, /database\.ssl\.ca: cannot read .*missing\.pem/]
  ]
  for (const [label, config, message] of refused) {
    it(`refuses ${label}`, () => {
      assert.throws(() => resolveConnectionOptions(config), message)
    })
  }
})

describe("the pool created at import", () => {
  it("passes nothing new by default (mysql2's safe default: no key retrieval)", async () => {
    writeDatabaseYaml("")
    const { db } = await importDatabase()
    const config = db.pool.config.connectionConfig
    assert.strictEqual(config.socketPath, undefined)
    assert.strictEqual(config.ssl, false) // mysql2's "no TLS"
    assert.strictEqual(config.allowPublicKeyRetrieval, false)
  })

  it("takes socket_path, ssl and allow_public_key_retrieval from the env", async () => {
    process.env.DB_SOCKET_PATH = "/run/mysqld/mysqld.sock"
    process.env.DB_SSL = "true"
    process.env.DB_ALLOW_PUBLIC_KEY_RETRIEVAL = "true"
    writeDatabaseYaml(
      '  socket_path: "%env(DB_SOCKET_PATH)%"\n  ssl: "%env(DB_SSL)%"\n' +
        '  allow_public_key_retrieval: "%env(DB_ALLOW_PUBLIC_KEY_RETRIEVAL)%"\n'
    )
    const { db } = await importDatabase()
    const config = db.pool.config.connectionConfig
    assert.strictEqual(config.socketPath, "/run/mysqld/mysqld.sock")
    assert.strictEqual(config.ssl.rejectUnauthorized, true)
    assert.strictEqual(config.allowPublicKeyRetrieval, true)
  })

  it("refuses a wrong value at import (startup)", async () => {
    process.env.DB_ALLOW_PUBLIC_KEY_RETRIEVAL = "maybe"
    writeDatabaseYaml('  allow_public_key_retrieval: "%env(DB_ALLOW_PUBLIC_KEY_RETRIEVAL)%"\n')
    await assert.rejects(
      () => import(`../src/orm/Database.ts?copy=${++copy}`),
      /database\.allow_public_key_retrieval must be true or false \(got "maybe"\)/
    )
  })

  it("a refused connection's error names the three settings (the pool's own error, code kept)", async () => {
    writeDatabaseYaml("")
    const { db } = await importDatabase()
    // The core pool's getConnection is what query / execute / getConnection go through
    db.pool.getConnection = (callback: (error: Error) => void) => {
      const error: Any = new Error("Server requested authentication using caching_sha2_password, ...")
      error.code = "PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED"
      process.nextTick(() => callback(error))
    }
    for (const run of [() => db.query("SELECT 1"), () => db.execute("SELECT 1"), () => db.getConnection()]) {
      await assert.rejects(run, (error: Any) => {
        assert.strictEqual(error.code, "PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED")
        assert.match(error.message, /^Server requested authentication using caching_sha2_password/)
        assert.match(error.message, /config\/database\.yaml/)
        for (const key of ["socket_path", "ssl", "allow_public_key_retrieval"])
          assert.match(error.message, new RegExp(key))
        return true
      })
    }
  })
})

describe("addConnectionHint", () => {
  it("leaves other errors alone and adds the hint once", () => {
    const other: Any = new Error("ECONNREFUSED")
    other.code = "ECONNREFUSED"
    assert.strictEqual(addConnectionHint(other), other)
    assert.strictEqual(other.message, "ECONNREFUSED")
    assert.strictEqual(addConnectionHint("text"), "text")

    const refused: Any = new Error("refused")
    refused.code = "PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED"
    addConnectionHint(refused)
    const once = refused.message
    addConnectionHint(refused)
    assert.strictEqual(refused.message, once)
  })
})
