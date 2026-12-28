import "reflect-metadata"

import { after, before, beforeEach, describe, it } from "node:test"
import * as assert from "node:assert"
import fs from "node:fs"
import http from "node:http"
import { AddressInfo } from "node:net"
import path from "node:path"
import { pathToFileURL } from "node:url"

import { enterTmpProject } from "./helpers/tmpProject.ts"

/**
 * F25 made save() write plain objects: the template's controllers must not let a client set columns it shouldn't
 * (role, is_verified, email...). The template's entities, repositories and controllers are copied into a temporary
 * project (imports pointed at this core) and called through a real server; the database is a recorder.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
const coreRoot = path.resolve(import.meta.dirname, "..")
const templateSrc = path.resolve(coreRoot, "..", "lyrajs-template", "template", "src")

let leave: () => void
let server: http.Server
let baseUrl = ""
let calls: { sql: string; params: unknown[] }[] = []
let db: Any
let originalQuery: Any

const STORED_USER = {
  id: 1,
  username: "ada",
  firstname: "Ada",
  lastname: "Lovelace",
  email: "ada@example.com",
  password: "$2b$10$storedhash",
  role: "ROLE_USER",
  validation_signature: null,
  signature_expires_at: null,
  is_verified: 1,
  is_active: 1,
  created_at: new Date("2026-01-01"),
  updated_at: new Date("2026-01-01")
}

const copyTemplate = (projectDir: string) => {
  const rewrite = (source: string) =>
    source
      .replace(/from "@lyra-js\/core"/g, `from ${JSON.stringify(pathToFileURL(path.join(coreRoot, "src", "index.ts")).href)}`)
      .replace(/from "@(entity|repository|services)\/([A-Za-z]+)"/g, (_m, folder, name) => {
        const dir = folder === "entity" ? "entity" : folder === "repository" ? "repository" : "services"
        return `from ${JSON.stringify(pathToFileURL(path.join(projectDir, "src", dir, `${name}.ts`)).href)}`
      })
  const files = [
    "entity/User.ts",
    "entity/ResetPassword.ts",
    "repository/UserRepository.ts",
    "repository/ResetPasswordRepository.ts",
    "services/EmailTemplateService.ts",
    "controller/UserController.ts",
    "controller/AuthController.ts"
  ]
  for (const file of files) {
    const target = path.join(projectDir, "src", file)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, rewrite(fs.readFileSync(path.join(templateSrc, file), "utf8")))
  }
}

before(async () => {
  leave = enterTmpProject(path.join(coreRoot, "tests"))
  copyTemplate(process.cwd())

  // Database recorder: the stored user for SELECTs by id, an insertId for INSERTs
  ;({ db } = await import("../src/orm/Database.ts"))
  originalQuery = db.query
  db.query = async (sql: string, params: unknown[] = []) => {
    calls.push({ sql, params })
    if (sql.startsWith("SELECT * FROM `user` WHERE id = ?")) return [[{ ...STORED_USER, id: Number(params[0]) }], []]
    if (sql.startsWith("INSERT")) return [{ insertId: 99 }, []]
    return [[], []]
  }

  const { createServer } = await import("../src/server/LyraServer.ts")
  const { logger } = await import("../src/logger/index.ts")
  for (const level of ["error", "warn", "info", "success", "debug"]) (logger as Any)[level] = () => {}
  const bcrypt = (await import("bcrypt")).default
  const jwt = (await import("jsonwebtoken")).default

  const app = createServer()
  app.register(bcrypt, "bcrypt")
  app.register(jwt, "jwt")
  // Authentication stand-in (no tokens here): req.user from the x-test-user header, right after httpRequestMiddleware
  const httpIndex = (app as Any).middlewares.findIndex((m: Any) => m.middleware.name === "httpRequestMiddleware")
  ;(app as Any).middlewares.splice(httpIndex + 1, 0, {
    path: "",
    middleware: (req: Any, _res: Any, next: Any) => {
      const header = req.headers["x-test-user"]
      if (header) req.user = { ...STORED_USER, ...JSON.parse(header) }
      next()
    }
  })

  server = await app.listen(0)
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

after(async () => {
  if (db) db.query = originalQuery
  await new Promise((r) => server?.close(r))
  leave?.()
  setImmediate(() => process.exit(process.exitCode ?? 0)) // imported modules keep handles open (F14)
})

beforeEach(() => {
  calls = []
})

const send = async (method: string, urlPath: string, user: Any, body: Any) => {
  const response = await fetch(baseUrl + urlPath, {
    method,
    headers: { "content-type": "application/json", "x-test-user": JSON.stringify(user) },
    body: JSON.stringify(body)
  })
  return { status: response.status, body: await response.json().catch(() => null) }
}

const writes = () => calls.filter((c) => /^(INSERT|UPDATE)/.test(c.sql))
const columnsOf = (sql: string) =>
  sql.startsWith("UPDATE")
    ? [...sql.matchAll(/`(\w+)` = \?/g)].map((m) => m[1])
    : [...(sql.match(/\(([^)]*)\) VALUES/)?.[1] ?? "").matchAll(/`(\w+)`/g)].map((m) => m[1])

const FORBIDDEN = ["role", "is_verified", "is_active", "validation_signature", "signature_expires_at", "email", "password", "created_at"]
const attack = {
  firstname: "Changed",
  role: "ROLE_SUPER_ADMIN",
  is_verified: 1,
  is_active: 1,
  email: "attacker@example.com",
  validation_signature: "x",
  created_at: "2000-01-01"
}

describe("template UserController / AuthController: no mass assignment", () => {
  it("PATCH /user/:user (own account) updates that user, allowed fields only", async () => {
    const res = await send("PATCH", "/user/1", { id: 1, role: "ROLE_USER" }, { data: attack })
    assert.strictEqual(res.status, 200, JSON.stringify(res.body))
    const w = writes()
    assert.strictEqual(w.length, 1, JSON.stringify(w))
    assert.match(w[0].sql, /^UPDATE `user` SET .* WHERE id = \?$/)
    assert.strictEqual(w[0].params[w[0].params.length - 1], 1)
    const columns = columnsOf(w[0].sql)
    assert.ok(columns.includes("firstname"), columns.join(","))
    for (const column of FORBIDDEN) assert.ok(!columns.includes(column), `${column} written: ${columns.join(",")}`)
  })

  it("PATCH /user/:user can't change the role, even for a user editing itself", async () => {
    await send("PATCH", "/user/1", { id: 1, role: "ROLE_USER" }, { data: { role: "ROLE_ADMIN" } })
    for (const w of writes()) assert.ok(!columnsOf(w.sql).includes("role"), w.sql)
  })

  it("PATCH /auth/update-account updates the signed-in user, allowed fields only (never an insert)", async () => {
    const res = await send("PATCH", "/auth/update-account", { id: 1, role: "ROLE_USER" }, { data: attack })
    assert.strictEqual(res.status, 200, JSON.stringify(res.body))
    const w = writes()
    assert.strictEqual(w.length, 1, JSON.stringify(w))
    assert.match(w[0].sql, /^UPDATE `user` SET .* WHERE id = \?$/)
    assert.strictEqual(w[0].params[w[0].params.length - 1], 1)
    const columns = columnsOf(w[0].sql)
    for (const column of FORBIDDEN) assert.ok(!columns.includes(column), `${column} written: ${columns.join(",")}`)
  })

  // "/user/": the route is declared "/" (F11, trailing slash)
  it("POST /user creates with ROLE_USER and a hashed password, whatever the body says", async () => {
    const res = await send("POST", "/user/", { id: 2, role: "ROLE_ADMIN" }, {
      data: {
        username: "newbie",
        firstname: "New",
        lastname: "Bie",
        email: "newbie@example.com",
        password: "Str0ng!Passw0rd",
        role: "ROLE_SUPER_ADMIN",
        is_verified: 1
      }
    })
    assert.strictEqual(res.status, 201, JSON.stringify(res.body))
    const insert = writes().find((c) => c.sql.startsWith("INSERT"))!
    assert.ok(insert, JSON.stringify(calls))
    const columns = columnsOf(insert.sql)
    const value = (name: string) => insert.params[columns.indexOf(name)]
    assert.strictEqual(value("role"), "ROLE_USER")
    assert.match(String(value("password")), /^\$2[aby]\$/)
    assert.notStrictEqual(value("is_verified"), 1)
  })

  it("POST /user refuses invalid data (the validation errors are thrown)", async () => {
    const res = await send("POST", "/user/", { id: 2, role: "ROLE_ADMIN" }, { data: { username: "x" } })
    assert.strictEqual(res.status, 400, JSON.stringify(res.body))
    assert.deepStrictEqual(writes(), [])
  })
})
