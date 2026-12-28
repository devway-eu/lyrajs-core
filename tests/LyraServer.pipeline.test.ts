import "reflect-metadata"

import { after, before, beforeEach, describe, it } from "node:test"
import * as assert from "node:assert"
import fs from "node:fs"
import http from "node:http"
import { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"

/**
 * Request pipeline tests (F1, F2, F3, F7): a step that answered must stop the request.
 * The server modules read config/*.yaml from the working directory when imported,
 * so they are imported from a temporary project folder. Requests go through a real
 * http.Server calling app.handleRequest (no DB, no controller discovery).
 */

const originalCwd = process.cwd()
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lyra-pipeline-test-"))

const CONFIG: Record<string, string> = {
  "database.yaml": 'database:\n  host: "localhost"\n  port: "3306"\n  user: "test"\n  password: "test"\n  name: "test"\n',
  "parameters.yaml": 'parameters:\n  api_name: "test"\n  api_version: "1.0.0"\n  api_env: "test"\n',
  "router.yaml": 'router:\n  base_path: ""\n',
  "mailer.yaml": 'mailer:\n  host: "localhost"\n  port: "25"\n  user: ""\n  pass: ""\n  sender: "test@example.com"\n',
  "redis.yaml": 'redis:\n  host: "localhost"\n  port: "6379"\n',
  "security.yaml": [
    "security:",
    "  jwt:",
    '    secret_key: "test"',
    "    token_expiration: 3600",
    '    secret_key_refresh: "test"',
    "    refresh_token_expiration: 86400",
    '    algorithm: "HS256"',
    "  rate_limiter:",
    "    time: 60000",
    "    max_attempts: 2",
    "    message: 'Too many attempts'",
    "  access_control:",
    "    - { path: /protected-by-config, roles: [ROLE_USER] }",
    "    - { path: /zone, roles: [ROLE_ADMIN] }",
    "    - { path: /zone/open, roles: [ROLE_USER] }",
    "    - { path: /trailing/, roles: [ROLE_ADMIN] }",
    "  role_hierarchy:",
    "    ROLE_ADMIN: ROLE_USER",
    "    ROLE_SUPER_ADMIN: ROLE_ADMIN",
    ""
  ].join("\n")
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any

let server: http.Server
let baseUrl = ""
let app: Any
let core: Any
let logs: { level: string; message: string }[] = []
const allLogs: { level: string; message: string }[] = []
let routeRuns = 0

const counted = (status = 200) => (_req: Any, res: Any) => {
  routeRuns++
  res.status(status).json({ ran: true })
}

const asUser = (role: string | null) => (req: Any, _res: Any, next: Any) => {
  req.user = role ? { id: 1, role } : null
  next()
}

/** Errors / warnings logged by the framework, or printed by Node, during the requests */
// Request-log lines ("GET /x ➞ SERVICE_UNAVAILABLE 503") are expected at error level for 5xx: left out
const errorLogs = () => logs.filter((l) => l.level === "error" && !l.message.includes(" ➞ "))
const headersSentLogs = () => logs.filter((l) => l.message.includes("ERR_HTTP_HEADERS_SENT") || l.message.includes("Cannot set headers"))

/** Waits for every pending callback (setImmediate checks, late writes) before asserting */
const settle = () => new Promise((resolve) => setTimeout(resolve, 30))

before(async () => {
  fs.mkdirSync(path.join(tmpDir, "config"))
  for (const [file, content] of Object.entries(CONFIG)) {
    fs.writeFileSync(path.join(tmpDir, "config", file), content)
  }
  process.chdir(tmpDir)

  const { createServer } = await import("../src/server/LyraServer.ts")
  const { logger } = await import("../src/logger/index.ts")
  core = {
    errors: await import("../src/errors/index.ts"),
    isAdmin: (await import("../src/middlewares/auth/isAdmin.ts")).isAdmin,
    rateLimit: (await import("../src/server/rateLimit.ts")).rateLimit,
    rateLimitSliding: (await import("../src/server/rateLimit.ts")).rateLimitSliding,
    AccessControl: (await import("../src/security/index.ts")).AccessControl
  }

  for (const level of ["error", "warn", "info", "success", "debug"]) {
    ;(logger as Any)[level] = (message: string) => {
      logs.push({ level, message: String(message) })
      allLogs.push({ level, message: String(message) })
    }
  }
  const originalConsoleError = console.error
  console.error = (...args: unknown[]) => {
    logs.push({ level: "error", message: args.map(String).join(" ") })
    void originalConsoleError
  }

  app = createServer()

  // ---- F1: route middlewares --------------------------------------------------------------
  app.get("/f1/sync-answer", (_req: Any, res: Any) => {
    res.status(403).json({ message: "refused" })
  }, counted())

  app.get("/f1/async-answer", async (_req: Any, res: Any) => {
    res.status(403).json({ message: "refused" })
  }, counted())

  app.get("/f1/answer-after-await", async (_req: Any, res: Any) => {
    await new Promise((resolve) => setTimeout(resolve, 5))
    res.status(403).json({ message: "refused" })
  }, counted())

  app.get("/f1/answer-and-next", (_req: Any, res: Any, next: Any) => {
    res.status(403).json({ message: "refused" })
    next()
  }, counted())

  app.get("/f1/answer-and-next-error", (_req: Any, res: Any, next: Any) => {
    res.status(503).json({ message: "maintenance" })
    next(new Error("stop"))
  }, counted())

  app.get("/f1/pass", (_req: Any, _res: Any, next: Any) => next(), counted())

  app.get("/f1/async-pass", async (_req: Any, _res: Any, next: Any) => {
    await new Promise((resolve) => setTimeout(resolve, 5))
    next()
  }, counted())

  app.get("/f1/throws", () => {
    throw new core.errors.ForbiddenException("nope")
  }, counted())

  app.get("/f1/two-middlewares", (_req: Any, _res: Any, next: Any) => next(), (_req: Any, res: Any) => {
    res.status(401).json({ message: "second refused" })
  }, counted())

  // ---- F2: isAdmin ------------------------------------------------------------------------
  app.get("/f2/anonymous", asUser(null), core.isAdmin, counted())
  app.get("/f2/user", asUser("ROLE_USER"), core.isAdmin, counted())
  app.get("/f2/admin", asUser("ROLE_ADMIN"), core.isAdmin, counted())
  app.get("/f2/super-admin", asUser("ROLE_SUPER_ADMIN"), core.isAdmin, counted())

  // ---- F3: rate limits --------------------------------------------------------------------
  app.get("/f3/default", core.rateLimit({ windowMs: 60000, max: 2, message: "Slow down" }), counted())
  app.get("/f3/sliding", core.rateLimitSliding({ windowMs: 60000, max: 2, message: "Slow down" }), counted())
  app.get(
    "/f3/custom-answer",
    core.rateLimit({
      windowMs: 60000,
      max: 1,
      handler: (_req: Any, res: Any) => {
        res.status(429).json({ custom: true })
      }
    }),
    counted()
  )

  // ---- I11: logging of error answers ------------------------------------------------------
  app.get("/i11/unauthorized", () => {
    throw new core.errors.UnauthorizedException("Please sign in")
  })
  app.get("/i11/not-found", () => {
    throw new core.errors.NotFoundException("Book")
  })
  app.get("/i11/crash", () => {
    throw new Error("database exploded")
  })
  app.get("/i11/http-500", () => {
    throw new core.errors.InternalServerErrorException("upstream failed")
  })

  // ---- F7: global middlewares -------------------------------------------------------------
  let laterGlobalRuns = 0
  app.use("/f7", (req: Any, res: Any, next: Any) => {
    if (req.headers["x-answer"] === "yes") {
      res.status(418).json({ message: "answered by a global middleware" })
      return
    }
    next()
  })
  app.use("/f7", (_req: Any, _res: Any, next: Any) => {
    laterGlobalRuns++
    next()
  })
  app.get("/f7/route", counted())
  app.__laterGlobalRuns = () => laterGlobalRuns

  // A cors-like middleware placed first (as Thinknaps does), answering preflights itself
  app.middlewares.unshift({
    path: "/f7-cors",
    middleware: (req: Any, res: Any, next: Any) => {
      res.setHeader("Access-Control-Allow-Origin", "https://app.example.com")
      if (req.method === "OPTIONS") {
        res.statusCode = 204
        res.end()
        return
      }
      next()
    }
  })
  app.options("/f7-cors/route", counted(204))

  // ---- F24 / F6: access_control ---------------------------------------------------------
  // Stands in for httpRequestMiddleware's authentication (no database here): placed right after it, it sets
  // req.user from the x-test-role header, as httpRequestMiddleware would from a valid token
  const httpIndex = app.middlewares.findIndex((m: Any) => m.middleware.name === "httpRequestMiddleware")
  assert.ok(httpIndex >= 0)
  app.middlewares.splice(httpIndex + 1, 0, {
    path: "",
    middleware: (req: Any, _res: Any, next: Any) => {
      const role = req.headers["x-test-role"]
      if (role) req.user = { id: 7, role, marker: "set before accessMiddleware" }
      next()
    }
  })
  const seenUser = (req: Any, res: Any) => {
    routeRuns++
    res.status(200).json({ marker: req.user?.marker ?? null })
  }
  for (const route of [
    "/protected-by-config",
    "/protected-by-config/sub",
    "/protected-by-configuration",
    "/zone/x",
    "/zone/open/x",
    "/trailing/x",
    "/auth",
    "/protected"
  ]) {
    app.get(route, seenUser)
  }

  // ---- F4: client IP ----------------------------------------------------------------------
  app.get("/f4/ip", (req: Any, res: Any) => res.status(200).json({ ip: req.ip }))
  app.get("/f4/limited", core.rateLimit({ windowMs: 60000, max: 1 }), counted())

  server = http.createServer((req, res) => app.handleRequest(req, res))
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

after(async () => {
  await new Promise((resolve) => server?.close(resolve))
  process.chdir(originalCwd)
  fs.rmSync(tmpDir, { recursive: true, force: true })
  // Imported modules keep handles open (rate limit cleanup timers, DB pool: F14)
  setImmediate(() => process.exit(process.exitCode ?? 0))
})

beforeEach(() => {
  routeRuns = 0
  logs = []
})

const get = async (urlPath: string, init: RequestInit = {}) => {
  const response = await fetch(baseUrl + urlPath, init)
  const text = await response.text()
  let body: Any = text
  try {
    body = JSON.parse(text)
  } catch {
    /* not JSON */
  }
  await settle()
  return { status: response.status, headers: response.headers, body }
}

describe("F1: a route middleware that answered stops the route", () => {
  it("sync middleware answering 403: the route does not run", async () => {
    const res = await get("/f1/sync-answer")
    assert.strictEqual(res.status, 403)
    assert.deepStrictEqual(res.body, { message: "refused" })
    assert.strictEqual(routeRuns, 0)
    assert.deepStrictEqual(errorLogs(), [])
  })

  it("async middleware answering 403: the route does not run", async () => {
    const res = await get("/f1/async-answer")
    assert.strictEqual(res.status, 403)
    assert.strictEqual(routeRuns, 0)
    assert.deepStrictEqual(errorLogs(), [])
  })

  it("middleware answering after an await: the route does not run", async () => {
    const res = await get("/f1/answer-after-await")
    assert.strictEqual(res.status, 403)
    assert.strictEqual(routeRuns, 0)
  })

  it("middleware answering then calling next(): the route does not run", async () => {
    const res = await get("/f1/answer-and-next")
    assert.strictEqual(res.status, 403)
    assert.deepStrictEqual(res.body, { message: "refused" })
    assert.strictEqual(routeRuns, 0)
    assert.deepStrictEqual(headersSentLogs(), [])
  })

  it("middleware answering then calling next(error): no route, no second answer, no error log", async () => {
    const res = await get("/f1/answer-and-next-error")
    assert.strictEqual(res.status, 503)
    assert.deepStrictEqual(res.body, { message: "maintenance" })
    assert.strictEqual(routeRuns, 0)
    assert.deepStrictEqual(errorLogs(), [])
    assert.deepStrictEqual(headersSentLogs(), [])
  })

  it("the second of two middlewares answering: the route does not run", async () => {
    const res = await get("/f1/two-middlewares")
    assert.strictEqual(res.status, 401)
    assert.strictEqual(routeRuns, 0)
  })

  it("middleware calling next(): the route runs once", async () => {
    const res = await get("/f1/pass")
    assert.strictEqual(res.status, 200)
    assert.strictEqual(routeRuns, 1)
  })

  it("async middleware calling next() after an await: the route runs once", async () => {
    const res = await get("/f1/async-pass")
    assert.strictEqual(res.status, 200)
    assert.strictEqual(routeRuns, 1)
  })

  it("middleware throwing: error answer, the route does not run", async () => {
    const res = await get("/f1/throws")
    assert.strictEqual(res.status, 403)
    assert.strictEqual(routeRuns, 0)
  })
})

describe("F2: isAdmin", () => {
  it("anonymous: 401, the route does not run", async () => {
    const res = await get("/f2/anonymous")
    assert.strictEqual(res.status, 401)
    assert.strictEqual(routeRuns, 0)
  })

  it("signed-in user without the admin role: 403, the route does not run", async () => {
    const res = await get("/f2/user")
    assert.strictEqual(res.status, 403)
    assert.strictEqual(routeRuns, 0)
  })

  it("ROLE_ADMIN: the route runs", async () => {
    const res = await get("/f2/admin")
    assert.strictEqual(res.status, 200)
    assert.strictEqual(routeRuns, 1)
  })

  it("ROLE_SUPER_ADMIN (inherits ROLE_ADMIN through role_hierarchy): the route runs", async () => {
    const res = await get("/f2/super-admin")
    assert.strictEqual(res.status, 200)
    assert.strictEqual(routeRuns, 1)
  })

  it("throws (so it stops the route on its own, whatever the pipeline does)", () => {
    const res = { status: () => res, json: () => res }
    assert.throws(() => core.isAdmin({ user: null }, res, () => {}), core.errors.UnauthorizedException)
    assert.throws(() => core.isAdmin({ user: { role: "ROLE_USER" } }, res, () => {}), core.errors.ForbiddenException)
  })
})

describe("AccessControl.hasRole", () => {
  it("is true for the role itself and every role it inherits", () => {
    const { AccessControl } = core
    assert.strictEqual(AccessControl.hasRole({ role: "ROLE_ADMIN" }, "ROLE_ADMIN"), true)
    assert.strictEqual(AccessControl.hasRole({ role: "ROLE_ADMIN" }, "ROLE_USER"), true)
    assert.strictEqual(AccessControl.hasRole({ role: "ROLE_SUPER_ADMIN" }, "ROLE_ADMIN"), true)
    assert.strictEqual(AccessControl.hasRole({ role: "ROLE_SUPER_ADMIN" }, "ROLE_USER"), true)
  })

  it("is false for a higher role, an unknown role, or no user", () => {
    const { AccessControl } = core
    assert.strictEqual(AccessControl.hasRole({ role: "ROLE_USER" }, "ROLE_ADMIN"), false)
    assert.strictEqual(AccessControl.hasRole({ role: "ROLE_ADMIN" }, "ROLE_SUPER_ADMIN"), false)
    assert.strictEqual(AccessControl.hasRole({ role: "ROLE_OTHER" }, "ROLE_USER"), false)
    assert.strictEqual(AccessControl.hasRole({}, "ROLE_USER"), false)
    assert.strictEqual(AccessControl.hasRole(null, "ROLE_USER"), false)
  })
})

describe("F3: rate limits stop the route", () => {
  for (const route of ["/f3/default", "/f3/sliding"]) {
    it(`${route}: over the limit answers 429 with retryAfter and the route does not run`, async () => {
      assert.strictEqual((await get(route)).status, 200)
      assert.strictEqual((await get(route)).status, 200)
      assert.strictEqual(routeRuns, 2)

      const res = await get(route)
      assert.strictEqual(res.status, 429)
      assert.strictEqual(res.body.message, "Slow down")
      assert.strictEqual(typeof res.body.retryAfter, "number")
      assert.ok(res.body.retryAfter > 0)
      assert.ok(Number(res.headers.get("retry-after")) > 0)
      assert.strictEqual(res.headers.get("x-ratelimit-remaining"), "0")
      assert.strictEqual(routeRuns, 2)
    })
  }

  it("a custom handler that answers also stops the route", async () => {
    assert.strictEqual((await get("/f3/custom-answer")).status, 200)
    const res = await get("/f3/custom-answer")
    assert.strictEqual(res.status, 429)
    assert.deepStrictEqual(res.body, { custom: true })
    assert.strictEqual(routeRuns, 1)
  })

  it("TooManyRequestsException carries status 429 and retryAfter", () => {
    const error = new core.errors.TooManyRequestsException("wait", 12)
    assert.ok(error instanceof core.errors.HttpException)
    assert.strictEqual(error.status, 429)
    assert.strictEqual(error.retryAfter, 12)
  })
})

describe("F7: a global middleware that answered stops the request", () => {
  it("later global middlewares and the route do not run", async () => {
    const before = app.__laterGlobalRuns()
    const res = await get("/f7/route", { headers: { "x-answer": "yes" } })
    assert.strictEqual(res.status, 418)
    assert.strictEqual(app.__laterGlobalRuns(), before)
    assert.strictEqual(routeRuns, 0)
    assert.deepStrictEqual(errorLogs(), [])
  })

  it("when nothing answers, every global middleware and the route run", async () => {
    const before = app.__laterGlobalRuns()
    const res = await get("/f7/route")
    assert.strictEqual(res.status, 200)
    assert.strictEqual(app.__laterGlobalRuns(), before + 1)
    assert.strictEqual(routeRuns, 1)
  })

  it("a preflight answered by a cors middleware placed first: its headers kept, no headers-sent error", async () => {
    const res = await get("/f7-cors/route", { method: "OPTIONS" })
    assert.strictEqual(res.status, 204)
    assert.strictEqual(res.headers.get("access-control-allow-origin"), "https://app.example.com")
    assert.strictEqual(routeRuns, 0)
    assert.deepStrictEqual(headersSentLogs(), [])
    assert.deepStrictEqual(errorLogs(), [])
  })
})

/** Lines logged by the error handler (the request logger's "➞" lines left out) */
const handlerLogs = () => logs.filter((l) => !l.message.includes(" ➞ "))

describe("I11: 4xx answers are warnings on one line, 5xx are errors with a stack", () => {
  for (const [route, status, message] of [
    ["/i11/unauthorized", 401, "Please sign in"],
    ["/i11/not-found", 404, "Book not found"],
    ["/f1/throws", 403, "nope"]
  ] as const) {
    it(`${status}: one warning line with time, method, path, status and message, no stack`, async () => {
      const res = await get(route)
      assert.strictEqual(res.status, status)
      const lines = handlerLogs()
      assert.strictEqual(lines.length, 1, JSON.stringify(lines))
      assert.strictEqual(lines[0].level, "warn")
      assert.match(lines[0].message, new RegExp(`^\\[\\d{4}-\\d{2}-\\d{2}T[^\\]]+\\] GET ${route} - ${status} - ${message}$`))
      assert.ok(!lines[0].message.includes("\n"))
      assert.ok(!lines.some((l) => l.message.includes("Stack")))
    })
  }

  it("429 from rateLimit: one warning line, no stack", async () => {
    await get("/f3/custom-answer") // limit of the custom route already reached: answered by its handler, nothing logged
    logs = []
    for (let i = 0; i < 3; i++) await get("/f3/default")
    const lines = handlerLogs()
    assert.ok(lines.length >= 1)
    assert.ok(lines.every((l) => l.level === "warn"), JSON.stringify(lines))
    assert.match(lines[lines.length - 1].message, /GET \/f3\/default - 429 - Slow down$/)
    assert.ok(!lines.some((l) => l.message.includes("Stack")))
  })

  it("a plain Error: error with status 500 (not undefined) and its stack", async () => {
    const res = await get("/i11/crash")
    assert.strictEqual(res.status, 500)
    const lines = handlerLogs()
    assert.ok(lines.every((l) => l.level === "error"), JSON.stringify(lines))
    assert.match(lines[0].message, /GET \/i11\/crash - 500 - database exploded/)
    assert.ok(!lines[0].message.includes("undefined"))
    assert.ok(lines.some((l) => l.message.startsWith("Stack: Error: database exploded")))
  })

  it("an HttpException 500: error with its stack", async () => {
    const res = await get("/i11/http-500")
    assert.strictEqual(res.status, 500)
    const lines = handlerLogs()
    assert.ok(lines.every((l) => l.level === "error"))
    assert.match(lines[0].message, /GET \/i11\/http-500 - 500 - upstream failed/)
    assert.ok(lines.some((l) => l.message.startsWith("Stack:")))
  })
})

describe("F24 / F6: access_control", () => {
  const as = (role?: string, extra: Record<string, string> = {}) => ({
    headers: { ...(role ? { "x-test-role": role } : {}), ...extra }
  })

  it("a rule protects its own path: anonymous gets 401, the route does not run", async () => {
    const res = await get("/protected-by-config")
    assert.strictEqual(res.status, 401)
    assert.strictEqual(routeRuns, 0)
  })

  it("a rule protects the paths below it (segment boundary)", async () => {
    assert.strictEqual((await get("/protected-by-config/sub")).status, 401)
    assert.strictEqual(routeRuns, 0)
  })

  it("a rule does not protect a longer name (/protected-by-configuration)", async () => {
    const res = await get("/protected-by-configuration")
    assert.strictEqual(res.status, 200)
    assert.strictEqual(routeRuns, 1)
  })

  it("prefixes of a rule are not protected (/, /protected, /auth)", async () => {
    assert.strictEqual((await get("/protected")).status, 200)
    assert.strictEqual((await get("/auth")).status, 200)
    assert.strictEqual((await get("/")).status, 404) // no route, but no 401
  })

  it("the query string and a trailing slash don't escape the rule", async () => {
    assert.strictEqual((await get("/protected-by-config?x=1")).status, 401)
    assert.strictEqual((await get("/protected-by-config/")).status, 401)
    assert.strictEqual((await get("/trailing/x")).status, 401) // rule written with a trailing slash
    assert.strictEqual(routeRuns, 0)
  })

  it("roles are checked: a user without the rule's role gets 403", async () => {
    const res = await get("/zone/x", as("ROLE_USER"))
    assert.strictEqual(res.status, 403)
    assert.strictEqual(routeRuns, 0)
  })

  it("roles go through role_hierarchy: ROLE_SUPER_ADMIN passes a ROLE_ADMIN rule", async () => {
    const res = await get("/zone/x", as("ROLE_SUPER_ADMIN"))
    assert.strictEqual(res.status, 200)
    assert.strictEqual(routeRuns, 1)
  })

  it("the longest matching rule wins: /zone/open (ROLE_USER) inside /zone (ROLE_ADMIN)", async () => {
    assert.strictEqual((await get("/zone/open/x", as("ROLE_USER"))).status, 200)
    assert.strictEqual((await get("/zone/open/x")).status, 401)
    assert.strictEqual(routeRuns, 1)
  })

  it("reuses req.user (no second authentication, nothing set before it undone)", async () => {
    // A bearer token is sent too: authenticating again would fail here (no user repository) and answer 401
    const res = await get("/protected-by-config", as("ROLE_USER", { authorization: "Bearer not-a-real-token" }))
    assert.strictEqual(res.status, 200)
    assert.deepStrictEqual(res.body, { marker: "set before accessMiddleware" })
  })

  it("a refusal is a 401 / 403 with its own message, not 'invalid token'", async () => {
    const res = await get("/zone/x", as("ROLE_USER"))
    assert.strictEqual(res.status, 403)
    assert.doesNotMatch(String(res.body.message), /invalid token/i)
  })

  it("AccessControl.getAccessRule / isRouteProtected", () => {
    const { AccessControl } = core
    assert.strictEqual(AccessControl.getAccessRule("/zone/open/a/b").path, "/zone/open")
    assert.strictEqual(AccessControl.getAccessRule("/zone").path, "/zone")
    assert.strictEqual(AccessControl.getAccessRule("/zone?x=1").path, "/zone")
    assert.strictEqual(AccessControl.getAccessRule("/zonex"), null)
    assert.strictEqual(AccessControl.getAccessRule("/"), null)
    assert.strictEqual(AccessControl.isRouteProtected("/protected-by-config/a"), true)
    assert.strictEqual(AccessControl.isRouteProtected("/protected"), false)
  })
})

describe("F4: client IP and trust proxy", () => {
  const withTrust = async (value: Any, header: string | undefined, fn: () => Promise<void>) => {
    app.setSetting("trust proxy", value)
    if (header) app.setSetting("client ip header", header)
    try {
      await fn()
    } finally {
      app.setSetting("trust proxy", false)
      app.setSetting("client ip header", "x-forwarded-for")
    }
  }

  it("trust proxy off (default): req.ip is the socket address, a spoofed X-Forwarded-For is ignored", async () => {
    const res = await get("/f4/ip", { headers: { "x-forwarded-for": "6.6.6.6" } })
    assert.strictEqual(res.body.ip, "127.0.0.1")
  })

  it("rateLimit can't be escaped by changing X-Forwarded-For", async () => {
    assert.strictEqual((await get("/f4/limited", { headers: { "x-forwarded-for": "1.1.1.1" } })).status, 200)
    assert.strictEqual((await get("/f4/limited", { headers: { "x-forwarded-for": "2.2.2.2" } })).status, 429)
    assert.strictEqual(routeRuns, 1)
  })

  it("a header while trust proxy is off: one warning per process", async () => {
    // earlier requests of this file may have warned already: check across two more requests
    await get("/f4/ip", { headers: { "x-forwarded-for": "6.6.6.6" } })
    await get("/f4/ip", { headers: { "x-forwarded-for": "7.7.7.7" } })
    const all = [...allLogs].filter((l) => l.level === "warn" && /trust proxy/.test(l.message))
    assert.strictEqual(all.length, 1, JSON.stringify(all))
    assert.match(all[0].message, /X-Forwarded-For/i)
  })

  it("trust proxy 'loopback': req.ip is the client the proxy added", async () => {
    await withTrust("loopback", undefined, async () => {
      const res = await get("/f4/ip", { headers: { "x-forwarded-for": "6.6.6.6, 198.51.100.4" } })
      assert.strictEqual(res.body.ip, "198.51.100.4")
    })
  })

  it("client ip header 'x-real-ip' with trust proxy 1", async () => {
    await withTrust(1, "x-real-ip", async () => {
      const res = await get("/f4/ip", { headers: { "x-real-ip": "198.51.100.9" } })
      assert.strictEqual(res.body.ip, "198.51.100.9")
    })
  })

  it("an invalid trust proxy setting throws when set", () => {
    assert.throws(() => app.setSetting("trust proxy", "nope"), /trust proxy/)
    assert.strictEqual(app.getSetting("trust proxy"), false)
  })
})
