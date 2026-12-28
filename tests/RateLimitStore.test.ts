import { afterEach, before, beforeEach, describe, it } from "node:test"
import * as assert from "node:assert"

import { FakeRedis } from "./helpers/fakeRedis.ts"

/**
 * I5: rate limit stores. A store interface, the in-memory store (default, unchanged behaviour) and a Redis store
 * (atomic fixed window, one prefix per limiter), with onStoreError: "memory" (default) | "allow" | "block".
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
let rateLimit: Any
let MemoryRateLimitStore: Any
let RedisRateLimitStore: Any
let errors: Any
let logger: Any
let logs: { level: string; message: string }[] = []

let prefixCount = 0
const uniquePrefix = (name: string) => `${name}-${++prefixCount}`

before(async () => {
  ;({ rateLimit } = await import("../src/server/rateLimit.ts"))
  ;({ MemoryRateLimitStore, RedisRateLimitStore } = await import("../src/server/rateLimitStores.ts"))
  errors = await import("../src/errors/index.ts")
  ;({ logger } = await import("../src/logger/index.ts"))
  for (const level of ["error", "warn", "info", "success", "debug"]) {
    logger[level] = (message: string) => logs.push({ level, message: String(message) })
  }
})

beforeEach(() => {
  logs = []
})

/** Runs a middleware once: "next" when it called next(), "sent" when it answered, or the error it threw */
const hit = async (middleware: Any, ip = "1.2.3.4") => {
  const headers: Record<string, string> = {}
  const res: Any = {
    setHeader: (k: string, v: string) => (headers[k.toLowerCase()] = v),
    status: (code: number) => {
      res.statusCode = code
      return res
    },
    json: () => (res.sent = true)
  }
  const req: Any = { headers: {}, socket: { remoteAddress: ip } }
  let nextCalled = false
  try {
    await middleware(req, res, () => (nextCalled = true))
  } catch (error) {
    return { outcome: "error" as const, error: error as Any, headers }
  }
  return { outcome: nextCalled ? ("next" as const) : ("sent" as const), headers }
}

const warnings = () => logs.filter((l) => l.level === "warn")

describe("MemoryRateLimitStore (default, unchanged)", () => {
  it("rateLimit without a store keeps counting in memory", async () => {
    const limiter = rateLimit({ windowMs: 60000, max: 2 })
    assert.strictEqual((await hit(limiter)).outcome, "next")
    assert.strictEqual((await hit(limiter)).outcome, "next")
    const third = await hit(limiter)
    assert.strictEqual(third.outcome, "error")
    assert.ok(third.error instanceof errors.TooManyRequestsException)
    assert.ok(limiter.store instanceof MemoryRateLimitStore)
  })

  it("resetKey / resetAll still work", async () => {
    const limiter = rateLimit({ windowMs: 60000, max: 1 })
    await hit(limiter)
    assert.strictEqual((await hit(limiter)).outcome, "error")
    await limiter.resetKey("1.2.3.4")
    assert.strictEqual((await hit(limiter)).outcome, "next")
    await limiter.resetAll()
    assert.strictEqual((await hit(limiter)).outcome, "next")
  })
})

describe("RedisRateLimitStore", () => {
  it("counts in Redis under lyra:ratelimit:<prefix>:<key>, with the window as expiry", async () => {
    const redis = new FakeRedis()
    const prefix = uniquePrefix("sign-in")
    const limiter = rateLimit({ windowMs: 60000, max: 2, store: new RedisRateLimitStore({ prefix, client: redis }) })

    assert.strictEqual((await hit(limiter)).outcome, "next")
    const second = await hit(limiter)
    assert.strictEqual(second.outcome, "next")
    assert.strictEqual(second.headers["x-ratelimit-remaining"], "0")
    const third = await hit(limiter)
    assert.strictEqual(third.outcome, "error")
    assert.ok(third.error.retryAfter > 0 && third.error.retryAfter <= 60)

    assert.deepStrictEqual(redis.keys(), [`lyra:ratelimit:${prefix}:1.2.3.4`])
    assert.strictEqual(redis.data.get(`lyra:ratelimit:${prefix}:1.2.3.4`)!.value, "3")
    assert.deepStrictEqual([...new Set(redis.commands)], ["eval"]) // one atomic command per hit
  })

  it("two limiters on one Redis with the same keys don't add up each other's counts", async () => {
    const redis = new FakeRedis()
    const a = rateLimit({ windowMs: 60000, max: 1, store: new RedisRateLimitStore({ prefix: uniquePrefix("a"), client: redis }) })
    const b = rateLimit({ windowMs: 60000, max: 1, store: new RedisRateLimitStore({ prefix: uniquePrefix("b"), client: redis }) })
    assert.strictEqual((await hit(a)).outcome, "next")
    assert.strictEqual((await hit(b)).outcome, "next")
    assert.strictEqual((await hit(a)).outcome, "error")
  })

  it("the window ends with the key's expiry", async () => {
    const redis = new FakeRedis()
    const limiter = rateLimit({ windowMs: 80, max: 1, store: new RedisRateLimitStore({ prefix: uniquePrefix("w"), client: redis }) })
    await hit(limiter)
    assert.strictEqual((await hit(limiter)).outcome, "error")
    await new Promise((r) => setTimeout(r, 120))
    assert.strictEqual((await hit(limiter)).outcome, "next")
  })

  it("a prefix declared twice throws", () => {
    const prefix = uniquePrefix("twice")
    new RedisRateLimitStore({ prefix, client: new FakeRedis() })
    assert.throws(() => new RedisRateLimitStore({ prefix, client: new FakeRedis() }), /already used/)
  })

  it("a prefix is required and must be a plain name", () => {
    assert.throws(() => new RedisRateLimitStore({ client: new FakeRedis() }), /prefix is required/)
    assert.throws(() => new RedisRateLimitStore({ prefix: "a:*", client: new FakeRedis() }), /prefix/)
  })

  it("resetKey / resetAll only touch this limiter's keys", async () => {
    const redis = new FakeRedis()
    const prefixA = uniquePrefix("ra")
    const prefixB = uniquePrefix("rb")
    const a = rateLimit({ windowMs: 60000, max: 1, store: new RedisRateLimitStore({ prefix: prefixA, client: redis }) })
    const b = rateLimit({ windowMs: 60000, max: 1, store: new RedisRateLimitStore({ prefix: prefixB, client: redis }) })
    await hit(a, "1.1.1.1")
    await hit(a, "2.2.2.2")
    await hit(b, "1.1.1.1")
    await a.resetKey("1.1.1.1")
    assert.deepStrictEqual(redis.keys(), [`lyra:ratelimit:${prefixA}:2.2.2.2`, `lyra:ratelimit:${prefixB}:1.1.1.1`])
    await a.resetAll()
    assert.deepStrictEqual(redis.keys(), [`lyra:ratelimit:${prefixB}:1.1.1.1`])
  })
})

describe("onStoreError", () => {
  let redis: FakeRedis
  afterEach(() => redis?.comeBack())

  const limiterWith = (options: Any = {}) => {
    redis = new FakeRedis()
    return rateLimit({
      windowMs: 60000,
      max: 2,
      storeRetryMs: 50,
      store: new RedisRateLimitStore({ prefix: uniquePrefix("err"), client: redis }),
      ...options
    })
  }

  it('"memory" (default): during an outage the limit still holds, in memory', async () => {
    const limiter = limiterWith()
    redis.goDown()
    assert.strictEqual((await hit(limiter)).outcome, "next")
    assert.strictEqual((await hit(limiter)).outcome, "next")
    assert.strictEqual((await hit(limiter)).outcome, "error")
  })

  it('"memory": one warning per outage, and back to Redis when it returns', async () => {
    const limiter = limiterWith()
    redis.goDown()
    await hit(limiter, "9.9.9.9")
    await hit(limiter, "9.9.9.9")
    assert.strictEqual(warnings().length, 1, JSON.stringify(logs))
    assert.match(warnings()[0].message, /in-memory/)

    redis.comeBack()
    await new Promise((r) => setTimeout(r, 70)) // storeRetryMs
    assert.strictEqual((await hit(limiter, "9.9.9.9")).outcome, "next") // counted in Redis again (fresh count)
    assert.ok(redis.keys().some((k) => k.endsWith(":9.9.9.9")))
    assert.ok(logs.some((l) => l.level === "info" && /back/i.test(l.message)))

    redis.goDown()
    await hit(limiter, "9.9.9.9")
    assert.strictEqual(warnings().length, 2) // a new outage warns again
  })

  it('"memory": a server that doesn\'t answer falls back after storeTimeoutMs', async () => {
    const limiter = limiterWith({ storeTimeoutMs: 30 })
    redis.hang()
    const started = Date.now()
    assert.strictEqual((await hit(limiter)).outcome, "next")
    assert.ok(Date.now() - started < 500)
    // during the outage, later hits don't wait for Redis
    const again = Date.now()
    await hit(limiter)
    assert.ok(Date.now() - again < 25)
  })

  it('"allow": the request goes through uncounted, one warning', async () => {
    const limiter = limiterWith({ onStoreError: "allow" })
    redis.goDown()
    for (let i = 0; i < 5; i++) assert.strictEqual((await hit(limiter)).outcome, "next")
    assert.strictEqual(warnings().length, 1)
  })

  it('"block": the request is refused with 503', async () => {
    const limiter = limiterWith({ onStoreError: "block" })
    redis.goDown()
    const result = await hit(limiter)
    assert.strictEqual(result.outcome, "error")
    assert.strictEqual(result.error.status, 503)
  })

  it("no Redis client (cache manager not enabled, no client given) is a store error", async () => {
    const limiter = rateLimit({
      windowMs: 60000,
      max: 1,
      store: new RedisRateLimitStore({ prefix: uniquePrefix("noclient"), client: () => null })
    })
    assert.strictEqual((await hit(limiter)).outcome, "next")
    assert.strictEqual((await hit(limiter)).outcome, "error") // memory fallback still limits
    assert.match(warnings()[0].message, /no Redis client/i)
  })

  it("an invalid onStoreError throws at creation", () => {
    assert.throws(() => rateLimit({ windowMs: 1000, max: 1, onStoreError: "ignore" }), /onStoreError/)
  })
})
