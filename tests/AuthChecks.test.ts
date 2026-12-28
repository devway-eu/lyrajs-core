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
 * F5 / I3 / I4: authentication checks through hooks (app.useAuthChecks({ isUserActive, isSessionActive })), applied
 * inside authentication (httpRequestMiddleware, accessMiddleware's fallback, authenticateToken(),
 * authenticateRefreshToken()); a hook that throws: 503, logged once per outage; req.auth.claims; extra claims in
 * tokens; requireRole().
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
const coreRoot = path.resolve(import.meta.dirname, "..")
const coreUrl = (file: string) => pathToFileURL(path.join(coreRoot, "src", file)).href

let leave: () => void
let jwt: Any
let AccessControl: Any
let requireRole: Any
let isAuthenticated: Any
let errors: Any
let createServer: Any
let db: Any
let originalQuery: Any
let logs: { level: string; message: string }[] = []
const servers: http.Server[] = []

const USERS: Record<number, Any> = {
  1: { id: 1, email: "ada@example.com", role: "ROLE_USER", deleted_at: null },
  2: { id: 2, email: "gone@example.com", role: "ROLE_USER", deleted_at: "2026-12-01 00:00:00" },
  3: { id: 3, email: "boss@example.com", role: "ROLE_SUPER_ADMIN", deleted_at: null }
}
let databaseDown = false

before(async () => {
  leave = enterTmpProject(path.join(coreRoot, "tests"))
  const src = path.join(process.cwd(), "src")
  fs.mkdirSync(path.join(src, "entity"), { recursive: true })
  fs.mkdirSync(path.join(src, "repository"), { recursive: true })
  fs.writeFileSync(
    path.join(src, "entity", "User.ts"),
    `import { Column, Table } from ${JSON.stringify(coreUrl("orm/decorator/index.ts"))}
@Table()
export class User {
  @Column({ type: "bigint", pk: true }) id: number = 0
  @Column({ type: "varchar", size: 255 }) email: string = ""
  @Column({ type: "varchar", size: 30 }) role: string = "ROLE_USER"
  @Column({ type: "timestamp", nullable: true }) deleted_at: string | null = null
}
`
  )
  fs.writeFileSync(
    path.join(src, "repository", "UserRepository.ts"),
    `import { Repository } from ${JSON.stringify(coreUrl("orm/Repository.ts"))}
import { User } from ${JSON.stringify(pathToFileURL(path.join(src, "entity", "User.ts")).href)}
export class UserRepository extends Repository<User> {
  constructor() { super(User) }
}
`
  )

  ;({ db } = await import("../src/orm/Database.ts"))
  originalQuery = db.query
  db.query = async (sql: string, params: unknown[] = []) => {
    if (databaseDown) throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" })
    if (sql.startsWith("SELECT * FROM `user` WHERE id = ?")) {
      const user = USERS[Number(params[0])]
      return [user ? [user] : [], []]
    }
    return [[], []]
  }

  jwt = (await import("jsonwebtoken")).default
  ;({ AccessControl } = await import("../src/security/index.ts"))
  ;({ requireRole } = await import("../src/middlewares/auth/requireRole.ts"))
  ;({ isAuthenticated } = await import("../src/middlewares/auth/isAuthenticated.ts"))
  errors = await import("../src/errors/index.ts")
  ;({ createServer } = await import("../src/server/LyraServer.ts"))
  const { logger } = await import("../src/logger/index.ts")
  for (const level of ["error", "warn", "info", "success", "debug"]) {
    ;(logger as Any)[level] = (message: string) => logs.push({ level, message: String(message) })
  }
})

after(async () => {
  if (db) db.query = originalQuery
  for (const server of servers) await new Promise((r) => server.close(r))
  AccessControl?.setAuthChecks({})
  leave?.()
  setImmediate(() => process.exit(process.exitCode ?? 0)) // imported modules keep handles open (F14)
})

beforeEach(() => {
  logs = []
  databaseDown = false
  AccessControl.setAuthChecks({})
})

const token = (claims: Any) => jwt.sign(claims, "test", { algorithm: "HS256", expiresIn: 3600 })
const refreshToken = (claims: Any) => jwt.sign(claims, "test-refresh", { algorithm: "HS256", expiresIn: 3600 })

/** An app with an isAuthenticated route answering req.user and req.auth, and requireRole routes */
const serve = async (setup: (app: Any) => void = () => {}) => {
  const app = createServer()
  setup(app)
  app.get("/me", isAuthenticated, (req: Any, res: Any) => res.status(200).json({ id: req.user.id, claims: req.auth?.claims ?? null }))
  app.get("/admin", requireRole("ROLE_ADMIN"), (_req: Any, res: Any) => res.status(200).json({ ok: true }))
  app.get("/staff", requireRole("ROLE_MODERATOR", "ROLE_ADMIN"), (_req: Any, res: Any) => res.status(200).json({ ok: true }))
  const server = http.createServer((req, res) => app.handleRequest(req, res))
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()))
  servers.push(server)
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return (urlPath: string, bearer?: string) =>
    fetch(url + urlPath, { headers: bearer ? { authorization: `Bearer ${bearer}` } : {} }).then(async (r) => ({
      status: r.status,
      body: await r.json().catch(() => null)
    }))
}

describe("without hooks: unchanged", () => {
  it("a valid token authenticates (even a soft-deleted user: the app decides)", async () => {
    const get = await serve()
    assert.strictEqual((await get("/me", token({ id: 1 }))).status, 200)
    assert.strictEqual((await get("/me", token({ id: 2 }))).status, 200)
    assert.strictEqual((await get("/me")).status, 401)
    assert.strictEqual((await get("/me", "not-a-token")).status, 401)
  })

  it("req.auth.claims holds the verified token's claims", async () => {
    const get = await serve()
    const res = await get("/me", token({ id: 1, sessionId: "s-1" }))
    assert.strictEqual(res.body.claims.sessionId, "s-1")
    assert.strictEqual(res.body.claims.id, 1)
  })
})

describe("app.useAuthChecks", () => {
  it("isUserActive false: signed out (401)", async () => {
    const get = await serve((app) => app.useAuthChecks({ isUserActive: (user: Any) => !user.deleted_at }))
    assert.strictEqual((await get("/me", token({ id: 1 }))).status, 200)
    assert.strictEqual((await get("/me", token({ id: 2 }))).status, 401)
  })

  it("isSessionActive gets the claims and the user; false: signed out (401); async hooks", async () => {
    const seen: Any[] = []
    const get = await serve((app) =>
      app.useAuthChecks({
        isSessionActive: async (claims: Any, user: Any) => {
          seen.push([claims.sessionId, user.id])
          return claims.sessionId === "open"
        }
      })
    )
    assert.strictEqual((await get("/me", token({ id: 1, sessionId: "open" }))).status, 200)
    assert.strictEqual((await get("/me", token({ id: 1, sessionId: "ended" }))).status, 401)
    assert.deepStrictEqual(seen, [
      ["open", 1],
      ["ended", 1]
    ])
  })

  it("each hook runs once per request", async () => {
    let calls = 0
    const get = await serve((app) => app.useAuthChecks({ isSessionActive: () => (calls++, true) }))
    await get("/me", token({ id: 1 }))
    assert.strictEqual(calls, 1)
  })

  it("access_control sees the refused user too (no isAuthenticated needed)", async () => {
    const { leaveProtected, get } = await (async () => {
      // /me-protected is covered by access_control in this app's config
      fs.writeFileSync(
        path.join(process.cwd(), "config", "security.yaml"),
        fs.readFileSync(path.join(process.cwd(), "config", "security.yaml"), "utf8").replace(
          "access_control: []",
          "access_control:\n    - { path: /protected, roles: [ROLE_USER] }"
        )
      )
      const get = await serve((app) => {
        app.useAuthChecks({ isUserActive: (user: Any) => !user.deleted_at })
        app.get("/protected", (_req: Any, res: Any) => res.status(200).json({ ok: true }))
      })
      return { leaveProtected: true, get }
    })()
    assert.ok(leaveProtected)
    assert.strictEqual((await get("/protected", token({ id: 1 }))).status, 200)
    assert.strictEqual((await get("/protected", token({ id: 2 }))).status, 401)
  })
})

describe("a hook that throws: 503 (fail closed, the session isn't ended), logged once per outage", () => {
  it("answers 503, not 401, and logs one error for several requests", async () => {
    let down = true
    const get = await serve((app) =>
      app.useAuthChecks({
        isSessionActive: () => {
          if (down) throw new Error("connect ECONNREFUSED 127.0.0.1:3306")
          return true
        }
      })
    )
    const first = await get("/me", token({ id: 1 }))
    assert.strictEqual(first.status, 503)
    assert.strictEqual((await get("/me", token({ id: 1 }))).status, 503)
    const outageErrors = logs.filter((l) => l.level === "error" && /authentication check/i.test(l.message))
    assert.strictEqual(outageErrors.length, 1, JSON.stringify(logs))

    down = false
    assert.strictEqual((await get("/me", token({ id: 1 }))).status, 200)
    down = true
    await get("/me", token({ id: 1 }))
    assert.strictEqual(logs.filter((l) => l.level === "error" && /authentication check/i.test(l.message)).length, 2) // new outage
  })

  it("the user lookup failing (database down) is an outage too: 503", async () => {
    const get = await serve()
    databaseDown = true
    assert.strictEqual((await get("/me", token({ id: 1 }))).status, 503)
  })

  it("a request without a token is not affected", async () => {
    const get = await serve((app) => app.useAuthChecks({ isSessionActive: () => { throw new Error("down") } }))
    assert.strictEqual((await get("/me")).status, 401)
  })
})

describe("AccessControl.authenticateToken / authenticateRefreshToken (outside a request)", () => {
  it("answer { user, claims }, null when refused, and throw a 503 error when a hook throws", async () => {
    AccessControl.setAuthChecks({ isUserActive: (user: Any) => !user.deleted_at })
    const ok = await AccessControl.authenticateToken(token({ id: 1, sessionId: "s" }))
    assert.strictEqual(ok.user.id, 1)
    assert.strictEqual(ok.claims.sessionId, "s")
    assert.strictEqual(await AccessControl.authenticateToken(token({ id: 2 })), null)
    assert.strictEqual(await AccessControl.authenticateToken("garbage"), null)
    assert.strictEqual(await AccessControl.authenticateToken(refreshToken({ id: 1 })), null) // other secret

    AccessControl.setAuthChecks({ isSessionActive: () => { throw new Error("down") } })
    await assert.rejects(
      () => AccessControl.authenticateToken(token({ id: 1 })),
      (e: Any) => e instanceof errors.ServiceUnavailableException && e.status === 503
    )
  })

  it("refresh tokens go through the same hooks, with context.kind 'refresh'", async () => {
    const kinds: string[] = []
    AccessControl.setAuthChecks({ isSessionActive: (claims: Any, _user: Any, context: Any) => (kinds.push(context.kind), claims.sessionId === "open") })
    assert.strictEqual((await AccessControl.authenticateRefreshToken(refreshToken({ id: 1, sessionId: "open" }))).user.id, 1)
    assert.strictEqual(await AccessControl.authenticateRefreshToken(refreshToken({ id: 1, sessionId: "ended" })), null)
    assert.strictEqual(await AccessControl.authenticateRefreshToken(token({ id: 1, sessionId: "open" })), null) // an access token isn't a refresh token
    assert.deepStrictEqual(kinds, ["refresh", "refresh"])
  })
})

describe("tokens carry the app's claims", () => {
  it("getNewToken(user, { sessionId }) / getNewRefreshToken(user, { sessionId }); id always the user's", async () => {
    const access = jwt.verify(await AccessControl.getNewToken({ id: 1 }, { sessionId: "s-9", id: 999 }), "test")
    assert.strictEqual(access.sessionId, "s-9")
    assert.strictEqual(access.id, 1)
    const refresh = jwt.verify(await AccessControl.getNewRefreshToken({ id: 1 }, { sessionId: "s-9" }), "test-refresh")
    assert.strictEqual(refresh.sessionId, "s-9")
    assert.strictEqual(jwt.verify(await AccessControl.getNewToken({ id: 1 }), "test").id, 1) // unchanged without claims
  })
})

describe("I4: requireRole(...roles)", () => {
  it("anonymous 401, without the role 403, inherited role (role_hierarchy) passes, any of several roles", async () => {
    const get = await serve()
    assert.strictEqual((await get("/admin")).status, 401)
    assert.strictEqual((await get("/admin", token({ id: 1 }))).status, 403)
    assert.strictEqual((await get("/admin", token({ id: 3 }))).status, 200) // ROLE_SUPER_ADMIN inherits ROLE_ADMIN
    assert.strictEqual((await get("/staff", token({ id: 3 }))).status, 200)
    assert.strictEqual((await get("/staff", token({ id: 1 }))).status, 403)
  })

  it("throws when called without a role", () => {
    assert.throws(() => requireRole(), /at least one role/)
  })
})
