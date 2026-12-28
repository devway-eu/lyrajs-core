import "reflect-metadata"

import { after, before, describe, it } from "node:test"
import * as assert from "node:assert"
import http from "node:http"
import { AddressInfo } from "node:net"

import { enterTmpProject } from "./helpers/tmpProject.ts"

/**
 * I2 / F8: named global middlewares and their placement (app.use(mw, { name, before, after, first })), a built-in
 * cors() placed right before optionsHandler, a better cors() (origin lists / functions, Vary, maxAge,
 * exposedHeaders), and error answers keeping the CORS headers.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
let leave: () => void
let createServer: Any
let cors: Any
let rateLimit: Any
let errors: Any
let isAuthenticated: Any
const servers: http.Server[] = []

before(async () => {
  leave = enterTmpProject()
  ;({ createServer } = await import("../src/server/LyraServer.ts"))
  ;({ cors } = await import("../src/server/middlewares/cors.ts"))
  ;({ rateLimit } = await import("../src/server/rateLimit.ts"))
  errors = await import("../src/errors/index.ts")
  ;({ isAuthenticated } = await import("../src/middlewares/auth/isAuthenticated.ts"))
  const { logger } = await import("../src/logger/index.ts")
  for (const level of ["error", "warn", "info", "success", "debug"]) (logger as Any)[level] = () => {}
})

after(async () => {
  for (const server of servers) await new Promise((r) => server.close(r))
  leave?.()
  setImmediate(() => process.exit(process.exitCode ?? 0)) // imported modules keep handles open (F14)
})

const BUILT_INS = ["optionsHandler", "logger", "httpRequestMiddleware", "accessMiddleware", "multipartMiddleware"]
const noop = (_req: Any, _res: Any, next: Any) => next()
const named = (name: string) => Object.defineProperty((_req: Any, _res: Any, next: Any) => next(), "name", { value: name })

/** Starts an app (real http.Server calling handleRequest) and answers its base URL */
const serve = async (setup: (app: Any) => void) => {
  const app = createServer()
  setup(app)
  const server = http.createServer((req, res) => app.handleRequest(req, res))
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()))
  servers.push(server)
  return { app, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }
}

describe("named middlewares and placement", () => {
  it("the built-ins have names, in order", () => {
    assert.deepStrictEqual(createServer().getMiddlewareNames(), BUILT_INS)
  })

  it("app.use(mw) appends (unnamed: <anonymous>), { name } names it", () => {
    const app = createServer()
    app.use(noop)
    app.use(noop, { name: "audit" })
    assert.deepStrictEqual(app.getMiddlewareNames(), [...BUILT_INS, "<anonymous>", "audit"])
  })

  it("{ before }, { after }, { first }, with or without a path", () => {
    const app = createServer()
    app.use(noop, { name: "activeSession", after: "accessMiddleware" })
    app.use(noop, { name: "maintenance", after: "activeSession" })
    app.use("/admin", noop, { name: "adminOnly", before: "multipartMiddleware" })
    app.use(noop, { name: "requestId", first: true })
    assert.deepStrictEqual(app.getMiddlewareNames(), [
      "requestId",
      "optionsHandler",
      "logger",
      "httpRequestMiddleware",
      "accessMiddleware",
      "activeSession",
      "maintenance",
      "adminOnly",
      "multipartMiddleware"
    ])
  })

  it("an unknown anchor or a duplicate name throws, listing the known names", () => {
    const app = createServer()
    assert.throws(() => app.use(noop, { after: "auth" }), /no middleware named "auth".*accessMiddleware/)
    assert.throws(() => app.use(noop, { name: "logger" }), /"logger" is already used/)
    assert.throws(() => app.use(noop, { before: "logger", after: "logger" }), /one of before, after, first/)
  })

  it("removeMiddleware(name) removes a built-in or a named one; an unknown name throws", () => {
    const app = createServer()
    app.use(noop, { name: "audit" })
    app.removeMiddleware("optionsHandler")
    app.removeMiddleware("audit")
    assert.deepStrictEqual(app.getMiddlewareNames(), BUILT_INS.slice(1))
    assert.throws(() => app.removeMiddleware("nothing"), /no middleware named "nothing"/)
  })

  it("a middleware placed after accessMiddleware sees req.user as set by authentication; one first doesn't", async () => {
    const seen: Record<string, unknown> = {}
    const { url } = await serve((app) => {
      app.use((req: Any, _res: Any, next: Any) => ((seen.first = req.user), next()), { name: "early", first: true })
      app.use((req: Any, _res: Any, next: Any) => ((seen.late = req.user), next()), { after: "accessMiddleware" })
      app.get("/x", (_req: Any, res: Any) => res.status(200).json({}))
    })
    await fetch(`${url}/x`)
    assert.strictEqual(seen.first, undefined)
    assert.strictEqual(seen.late, null) // httpRequestMiddleware sets null without a token
  })
})

describe("F8: the built-in cors() is placed right before optionsHandler", () => {
  it("app.use(cors()) without placement options lands right before optionsHandler (named cors)", () => {
    const app = createServer()
    app.use(noop, { name: "requestId", first: true })
    app.use(cors({ origin: "https://app.example.com" }))
    assert.deepStrictEqual(app.getMiddlewareNames(), ["requestId", "cors", ...BUILT_INS])
  })

  it("an explicit placement is respected (no automatic move)", () => {
    const app = createServer()
    app.use(cors({ origin: "https://app.example.com" }), { after: "logger" })
    assert.deepStrictEqual(app.getMiddlewareNames(), ["optionsHandler", "logger", "cors", ...BUILT_INS.slice(2)])
    const first = createServer()
    first.use(noop, { name: "x" })
    first.use(cors({ origin: "https://app.example.com" }), { first: true })
    assert.deepStrictEqual(first.getMiddlewareNames(), ["cors", ...BUILT_INS, "x"])
  })

  it("a preflight is answered with the app's cors() options, not optionsHandler's", async () => {
    const { url } = await serve((app) => {
      app.use(cors({ origin: ["https://app.example.com", "https://admin.example.com"], credentials: true, maxAge: 600 }))
      app.get("/x", (_req: Any, res: Any) => res.status(200).json({}))
    })
    const res = await fetch(`${url}/x`, { method: "OPTIONS", headers: { origin: "https://admin.example.com", "access-control-request-method": "GET" } })
    assert.strictEqual(res.status, 204)
    assert.strictEqual(res.headers.get("access-control-allow-origin"), "https://admin.example.com")
    assert.strictEqual(res.headers.get("access-control-allow-credentials"), "true")
    assert.strictEqual(res.headers.get("access-control-max-age"), "600")
    assert.match(res.headers.get("vary") ?? "", /Origin/)
  })

  it("without cors(), optionsHandler still answers preflights (fallback)", async () => {
    const { url } = await serve(() => {})
    const res = await fetch(`${url}/x`, { method: "OPTIONS" })
    assert.strictEqual(res.status, 204)
    assert.strictEqual(res.headers.get("access-control-allow-origin"), "*")
  })

  it("removeMiddleware('optionsHandler'): OPTIONS reaches routing", async () => {
    const { url } = await serve((app) => {
      app.removeMiddleware("optionsHandler")
      app.options("/x", (_req: Any, res: Any) => res.status(200).json({ routed: true }))
    })
    const res = await fetch(`${url}/x`, { method: "OPTIONS" })
    assert.strictEqual(res.status, 200)
    assert.deepStrictEqual(await res.json(), { routed: true })
  })
})

describe("cors() options", () => {
  const preflight = async (options: Any, origin?: string) => {
    const { url } = await serve((app) => app.use(cors(options)))
    const res = await fetch(`${url}/x`, { method: "OPTIONS", headers: origin ? { origin } : {} })
    return res.headers
  }

  it("no origin option: * (no Vary)", async () => {
    const headers = await preflight({}, "https://any.example.com")
    assert.strictEqual(headers.get("access-control-allow-origin"), "*")
    assert.doesNotMatch(headers.get("vary") ?? "", /Origin/)
  })

  it("a string: reflected when it matches, nothing sent otherwise", async () => {
    assert.strictEqual((await preflight({ origin: "https://app.example.com" }, "https://app.example.com")).get("access-control-allow-origin"), "https://app.example.com")
    assert.strictEqual((await preflight({ origin: "https://app.example.com" }, "https://evil.example.com")).get("access-control-allow-origin"), null)
  })

  it("a list: the matching origin reflected, with Vary: Origin; no match: nothing", async () => {
    const options = { origin: ["https://app.example.com", "https://admin.example.com"] }
    const ok = await preflight(options, "https://app.example.com")
    assert.strictEqual(ok.get("access-control-allow-origin"), "https://app.example.com")
    assert.match(ok.get("vary") ?? "", /Origin/)
    assert.strictEqual((await preflight(options, "https://evil.example.com")).get("access-control-allow-origin"), null)
  })

  it("a function: true reflects the origin, false sends nothing", async () => {
    const options = { origin: (origin: string | undefined) => !!origin && origin.endsWith(".example.com") }
    assert.strictEqual((await preflight(options, "https://shop.example.com")).get("access-control-allow-origin"), "https://shop.example.com")
    assert.strictEqual((await preflight(options, "https://example.org")).get("access-control-allow-origin"), null)
  })

  it("credentials with * is refused when cors() is created", () => {
    assert.throws(() => cors({ credentials: true }), /credentials.*"\*"/)
    assert.throws(() => cors({ origin: "*", credentials: true }), /credentials.*"\*"/)
  })

  it("methods / headers / exposedHeaders as strings or lists", async () => {
    const { url } = await serve((app) => {
      app.use(cors({ origin: "https://app.example.com", methods: ["GET", "POST"], headers: ["Content-Type"], exposedHeaders: ["Retry-After", "X-RateLimit-Remaining"] }))
      app.get("/x", (_req: Any, res: Any) => res.status(200).json({}))
    })
    const pre = await fetch(`${url}/x`, { method: "OPTIONS", headers: { origin: "https://app.example.com" } })
    assert.strictEqual(pre.headers.get("access-control-allow-methods"), "GET, POST")
    assert.strictEqual(pre.headers.get("access-control-allow-headers"), "Content-Type")
    const res = await fetch(`${url}/x`, { headers: { origin: "https://app.example.com" } })
    assert.strictEqual(res.headers.get("access-control-expose-headers"), "Retry-After, X-RateLimit-Remaining")
  })

  it("a Vary header already set when cors() runs is kept, Origin added", async () => {
    const { url } = await serve((app) => {
      app.use((_req: Any, res: Any, next: Any) => (res.setHeader("Vary", "Accept-Encoding"), next()), { first: true })
      app.use(cors({ origin: ["https://app.example.com"] }))
      app.get("/x", (_req: Any, res: Any) => res.status(200).json({}))
    })
    const res = await fetch(`${url}/x`, { headers: { origin: "https://app.example.com" } })
    assert.strictEqual(res.headers.get("vary"), "Accept-Encoding, Origin")
  })
})

describe("error answers keep the CORS headers", () => {
  const origin = "https://app.example.com"
  const setup = async () =>
    serve((app) => {
      app.use(cors({ origin: [origin, "https://admin.example.com"], credentials: true, exposedHeaders: ["Retry-After", "X-RateLimit-Limit", "X-RateLimit-Remaining"] }))
      app.get("/limited", rateLimit({ windowMs: 60000, max: 0 }), (_req: Any, res: Any) => res.status(200).json({}))
      app.get("/down", () => {
        throw new errors.HttpException("Maintenance", 503)
      })
      app.get("/private", isAuthenticated, (_req: Any, res: Any) => res.status(200).json({}))
    })

  it("a thrown 429 carries Access-Control-Allow-Origin, and Retry-After is exposed", async () => {
    const { url } = await setup()
    const res = await fetch(`${url}/limited`, { headers: { origin } })
    assert.strictEqual(res.status, 429)
    assert.strictEqual(res.headers.get("access-control-allow-origin"), origin)
    assert.strictEqual(res.headers.get("access-control-allow-credentials"), "true")
    assert.match(res.headers.get("access-control-expose-headers") ?? "", /Retry-After/)
    assert.ok(Number(res.headers.get("retry-after")) > 0)
    assert.strictEqual((await res.json()).status, 429)
  })

  it("a thrown 503 carries Access-Control-Allow-Origin", async () => {
    const { url } = await setup()
    const res = await fetch(`${url}/down`, { headers: { origin } })
    assert.strictEqual(res.status, 503)
    assert.strictEqual(res.headers.get("access-control-allow-origin"), origin)
  })

  it("a 401 carries Access-Control-Allow-Origin", async () => {
    const { url } = await setup()
    const res = await fetch(`${url}/private`, { headers: { origin } })
    assert.strictEqual(res.status, 401)
    assert.strictEqual(res.headers.get("access-control-allow-origin"), origin)
  })
})
