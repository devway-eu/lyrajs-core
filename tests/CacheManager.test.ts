import { before, beforeEach, describe, it } from "node:test"
import * as assert from "node:assert"

import { FakeRedis } from "./helpers/fakeRedis.ts"

/**
 * Cache manager (C1–C6): TTLs, never throwing, replay of missed invalidations, SCAN-based clear under the cache
 * prefix only (never the rate limit counters), redis.yaml options (Unix socket path, username, db, tls), exports.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
let cache: Any
let CacheAccessor: Any
let createCacheSlice: Any
let buildRedisOptions: Any
let RedisRateLimitStore: Any
let rateLimit: Any
let logger: Any
let logs: { level: string; message: string }[] = []
let redis: FakeRedis

const settle = () => new Promise((r) => setTimeout(r, 10))
const warnings = () => logs.filter((l) => l.level === "warn")

before(async () => {
  const cacheManager = await import("../src/cacheManager/index.ts")
  cache = cacheManager.cacheAccessor
  CacheAccessor = cacheManager.CacheAccessor
  createCacheSlice = cacheManager.createCacheSlice
  buildRedisOptions = cacheManager.buildRedisOptions
  ;({ RedisRateLimitStore } = await import("../src/server/rateLimitStores.ts"))
  ;({ rateLimit } = await import("../src/server/rateLimit.ts"))
  ;({ logger } = await import("../src/logger/index.ts"))
  for (const level of ["error", "warn", "info", "success", "debug"]) {
    logger[level] = (message: string) => logs.push({ level, message: String(message) })
  }
  CacheAccessor.enable()
})

beforeEach(() => {
  logs = []
  redis = new FakeRedis()
  cache.useClient(redis)
})

describe("C6: exports", () => {
  it("cacheAccessor, CacheAccessor and buildRedisOptions are exported", () => {
    assert.ok(cache instanceof CacheAccessor)
    assert.strictEqual(typeof buildRedisOptions, "function")
  })
})

describe("keys under the cache prefix", () => {
  it("set / get use lyra:cache:<key>; a slice's dataKey stays the logical key", async () => {
    await cache.set("a", { x: 1 }, 60)
    assert.deepStrictEqual(redis.keys(), ["lyra:cache:a"])
    assert.deepStrictEqual(await cache.get("a"), { x: 1 })

    const slice = createCacheSlice({ name: "books", DefaultTTL: "1 hour", schema: { byId: { keyBuilder: (id: Any) => `id:${id}` } } })
    const hook = await slice.hooks.useByIdCache(7)
    assert.strictEqual(hook.dataKey, "books:id:7")
    await hook.setCachedData({ title: "T" })
    assert.ok(redis.keys().includes("lyra:cache:books:id:7"))
    assert.deepStrictEqual((await slice.hooks.useByIdCache(7)).cachedData, { title: "T" })
    await hook.invalidateCachedData()
    assert.ok(!redis.keys().includes("lyra:cache:books:id:7"))
  })

  it("the prefix is configurable, and can't be empty", () => {
    cache.useClient(redis, { prefix: "app:cache:" })
    return cache.set("k", 1).then(() => {
      assert.deepStrictEqual(redis.keys(), ["app:cache:k"])
      assert.throws(() => cache.useClient(redis, { prefix: "" }), /prefix/)
    })
  })
})

describe("C1 / C2: TTL", () => {
  it('"forever" stores without expiry (was SETEX -1, a Redis error)', async () => {
    await cache.set("f", 1, "forever")
    assert.ok(redis.commands.includes("set"))
    assert.strictEqual(await cache.ttl("f"), -1)
    assert.deepStrictEqual(warnings(), [])
  })

  it("valid strings: seconds to years, singular or plural", () => {
    assert.strictEqual(cache.strToTTL("1 second"), 1)
    assert.strictEqual(cache.strToTTL("30 seconds"), 30)
    assert.strictEqual(cache.strToTTL("2 hours"), 7200)
    assert.strictEqual(cache.strToTTL("6 months"), 6 * 30 * 86400)
  })

  it("an invalid TTL string throws when the slice is created", () => {
    assert.throws(() => createCacheSlice({ name: "x", DefaultTTL: "2h", schema: {} }), /Invalid TTL/)
    assert.throws(
      () => createCacheSlice({ name: "x", DefaultTTL: "1 hour", schema: { a: { keyBuilder: () => "a", ttl: "soon" } } }),
      /Invalid TTL/
    )
  })

  it("an invalid TTL given to set() warns and doesn't cache (no silent 'forever')", async () => {
    await cache.set("bad", 1, "2h")
    await cache.set("bad2", 1, 0)
    assert.deepStrictEqual(redis.keys(), [])
    assert.strictEqual(warnings().length, 2)
  })
})

describe("C3: cache operations never throw", () => {
  it("with Redis down every operation answers its fallback, one warning per outage", async () => {
    await cache.set("a", 1)
    redis.goDown()
    assert.strictEqual(await cache.get("a"), null)
    await cache.set("b", 2)
    assert.strictEqual(await cache.delete("a"), 0)
    assert.strictEqual(await cache.exists("a"), false)
    assert.strictEqual(await cache.increment("n"), 0)
    assert.strictEqual(await cache.decrement("n"), 0)
    assert.strictEqual(await cache.expire("a", 10), false)
    assert.strictEqual(await cache.ttl("a"), -2)
    assert.strictEqual(await cache.clear("*"), 0)
    assert.strictEqual(warnings().length, 1, JSON.stringify(logs))

    redis.comeBack()
    await settle()
    redis.goDown()
    await cache.get("a")
    assert.strictEqual(warnings().length, 2) // new outage, new warning
  })

  it("with the cache manager disabled, operations are silent no-ops", async () => {
    const disabled = new CacheAccessor()
    CacheAccessor.disable()
    try {
      assert.strictEqual(await disabled.get("a"), null)
      await disabled.set("a", 1)
      assert.strictEqual(await disabled.delete("a"), 0)
    } finally {
      CacheAccessor.enable()
    }
    assert.deepStrictEqual(warnings(), [])
  })
})

describe("missed invalidations: onReconnect", () => {
  const seed = async () => {
    await cache.set("a", 1)
    await cache.set("b", 2)
    await cache.set("c", 3)
    // a rate limit counter on the same Redis
    redis.data.set("lyra:ratelimit:sign-in:1.2.3.4", { value: "3", expiresAt: null })
  }

  it('"replay" (default): deletes that failed during the outage are replayed on reconnect', async () => {
    await seed()
    redis.goDown()
    await cache.delete("a")
    await cache.delete("b")
    redis.comeBack()
    await settle()
    assert.deepStrictEqual(redis.keys(), ["lyra:cache:c", "lyra:ratelimit:sign-in:1.2.3.4"])
  })

  it('"replay": a slice invalidation missed during the outage is replayed', async () => {
    const slice = createCacheSlice({ name: "s", DefaultTTL: "1 hour", schema: { one: { keyBuilder: () => "one" } } })
    const hook = await slice.hooks.useOneCache()
    await hook.setCachedData("viewer-specific")
    redis.goDown()
    await hook.invalidateCachedData()
    redis.comeBack()
    await settle()
    assert.ok(!redis.keys().includes("lyra:cache:s:one"))
  })

  it('"replay": if the queue overflowed, the cache prefix is cleared instead (never the rate limit keys)', async () => {
    cache.useClient(redis, { replayQueueSize: 2 })
    await seed()
    redis.goDown()
    await cache.delete("a")
    await cache.delete("b", "c") // 3 keys > 2
    redis.comeBack()
    await settle()
    assert.deepStrictEqual(redis.keys(), ["lyra:ratelimit:sign-in:1.2.3.4"])
    assert.ok(logs.some((l) => /overflow/i.test(l.message)))
  })

  it('"clear": the cache prefix is cleared on reconnect', async () => {
    cache.useClient(redis, { onReconnect: "clear" })
    await seed()
    redis.goDown()
    await cache.get("a")
    redis.comeBack()
    await settle()
    assert.deepStrictEqual(redis.keys(), ["lyra:ratelimit:sign-in:1.2.3.4"])
  })

  it('"none": nothing happens on reconnect', async () => {
    cache.useClient(redis, { onReconnect: "none" })
    await seed()
    redis.goDown()
    await cache.delete("a")
    redis.comeBack()
    await settle()
    assert.ok(redis.keys().includes("lyra:cache:a"))
  })

  it("an invalid onReconnect throws", () => {
    assert.throws(() => cache.useClient(redis, { onReconnect: "flush" }), /onReconnect/)
  })
})

describe("C4: clear", () => {
  it("requires a pattern: without one, warns and deletes nothing", async () => {
    await cache.set("a", 1)
    assert.strictEqual(await cache.clear(), 0)
    assert.deepStrictEqual(redis.keys(), ["lyra:cache:a"])
    assert.strictEqual(warnings().length, 1)
  })

  it("uses SCAN (never KEYS) and only matches under the cache prefix", async () => {
    await cache.set("book:1", 1)
    await cache.set("book:2", 2)
    await cache.set("book:3", 3)
    await cache.set("author:1", 1)
    redis.data.set("book:outside-prefix", { value: "x", expiresAt: null })
    assert.strictEqual(await cache.clear("book:*"), 3)
    assert.deepStrictEqual(redis.keys(), ["book:outside-prefix", "lyra:cache:author:1"])
    assert.ok(redis.commands.includes("scan"))
    assert.ok(!redis.commands.includes("keys"))
  })

  it("never touches rate limit counters, even with a cache prefix that contains them", async () => {
    cache.useClient(redis, { prefix: "lyra:" })
    const limiter = rateLimit({
      windowMs: 60000,
      max: 5,
      store: new RedisRateLimitStore({ prefix: "clear-test", client: redis })
    })
    await limiter({ headers: {}, socket: { remoteAddress: "5.5.5.5" } }, { setHeader() {} }, () => {})
    await cache.set("page:1", "x")
    assert.deepStrictEqual(redis.keys(), ["lyra:page:1", "lyra:ratelimit:clear-test:5.5.5.5"])

    await cache.clear("*")
    assert.deepStrictEqual(redis.keys(), ["lyra:ratelimit:clear-test:5.5.5.5"])
  })
})

describe("C5: redis.yaml options", () => {
  it("host / port / password / username / db / tls", () => {
    assert.deepStrictEqual(
      buildRedisOptions({ host: "redis.internal", port: "6380", password: "secret", username: "app", db: "2", tls: true }),
      { host: "redis.internal", port: 6380, password: "secret", username: "app", db: 2, tls: {} }
    )
  })

  it("a Unix socket path replaces host / port", () => {
    assert.deepStrictEqual(buildRedisOptions({ path: "/run/redis/redis.sock", host: "localhost", port: "6379", password: "secret" }), {
      path: "/run/redis/redis.sock",
      password: "secret"
    })
  })

  it("`user` (the template's key) is accepted as the username; `username` wins", () => {
    assert.strictEqual(buildRedisOptions({ host: "h", user: "u1" }).username, "u1")
    assert.strictEqual(buildRedisOptions({ host: "h", user: "u1", username: "u2" }).username, "u2")
  })

  it("values left empty (an unset %env()%) are left out", () => {
    assert.deepStrictEqual(buildRedisOptions({ host: "h", port: "", user: "", password: "", db: "", tls: "", path: "" }), { host: "h" })
  })

  it("tls given as an object is passed as is; tls false is left out", () => {
    assert.deepStrictEqual(buildRedisOptions({ host: "h", tls: { servername: "h" } }).tls, { servername: "h" })
    assert.strictEqual(buildRedisOptions({ host: "h", tls: false }).tls, undefined)
    assert.strictEqual(buildRedisOptions({ host: "h", tls: "false" }).tls, undefined)
  })

  it("invalid port / db throw a clear error", () => {
    assert.throws(() => buildRedisOptions({ host: "h", port: "abc" }), /port/)
    assert.throws(() => buildRedisOptions({ host: "h", db: "-1" }), /db/)
  })
})
