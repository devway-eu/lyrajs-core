import { after, before, describe, it } from "node:test"
import * as assert from "node:assert"

import { Redis } from "ioredis"

/**
 * I5 + cache manager on a real Redis. Skipped unless LYRA_TEST_REDIS_URL is set:
 *   LYRA_TEST_REDIS_URL="redis://:password@127.0.0.1:6379/0"
 *   LYRA_TEST_REDIS_URL="/run/redis/redis.sock" LYRA_TEST_REDIS_PASSWORD="..."   (Unix socket)
 * Every key it writes is under a random prefix (lyratest-<random>:), deleted at the end: existing data is not touched.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any

const url = process.env.LYRA_TEST_REDIS_URL || ""
const run = Math.random().toString(36).slice(2, 10)
const root = `lyratest-${run}:`

let client: Redis
let CacheAccessor: Any
let RedisRateLimitStore: Any
let rateLimit: Any
let cacheManager: Any

const cleanup = async () => {
  let cursor = "0"
  do {
    const [next, keys] = await client.scan(cursor, "MATCH", `${root}*`, "COUNT", 500)
    cursor = next
    if (keys.length > 0) await client.del(...keys)
  } while (cursor !== "0")
}

const ownKeys = async () => {
  const found: string[] = []
  let cursor = "0"
  do {
    const [next, keys] = await client.scan(cursor, "MATCH", `${root}*`, "COUNT", 500)
    cursor = next
    found.push(...keys)
  } while (cursor !== "0")
  return found.sort()
}

const hit = (limiter: Any, ip: string) =>
  limiter({ headers: {}, socket: { remoteAddress: ip } }, { setHeader() {} }, () => {}).then(
    () => "next",
    (error: Any) => error
  )

if (!url) {
  describe("Redis (real server)", () => {
    it("skipped: set LYRA_TEST_REDIS_URL to run against a real Redis", { skip: true }, () => {})
  })
} else {
  describe(`Redis (real server, keys under ${root})`, () => {
    before(async () => {
      client = url.startsWith("/")
        ? new Redis({ path: url, password: process.env.LYRA_TEST_REDIS_PASSWORD || undefined })
        : new Redis(url)
      cacheManager = await import("../src/cacheManager/index.ts")
      ;({ CacheAccessor } = cacheManager)
      ;({ RedisRateLimitStore } = await import("../src/server/rateLimitStores.ts"))
      ;({ rateLimit } = await import("../src/server/rateLimit.ts"))
      CacheAccessor.enable()
    })

    after(async () => {
      if (client) {
        await cleanup()
        await client.quit()
      }
    })

    const store = (prefix: string, namespace = `${root}ratelimit:`) => new RedisRateLimitStore({ prefix, client, namespace })

    it("concurrent hits are counted atomically (no lost or duplicated count)", async () => {
      const s = store("concurrent")
      const results = await Promise.all(Array.from({ length: 50 }, () => s.increment("ip", 60000)))
      const counts = results.map((r: Any) => r.count).sort((a: number, b: number) => a - b)
      assert.deepStrictEqual(counts, Array.from({ length: 50 }, (_, i) => i + 1))
      const pttl = await client.pttl(`${root}ratelimit:concurrent:ip`)
      assert.ok(pttl > 0 && pttl <= 60000, String(pttl))
    })

    it("the limit holds and the window ends with the key's expiry", async () => {
      const limiter = rateLimit({ windowMs: 300, max: 2, store: store("window") })
      assert.strictEqual(await hit(limiter, "1.1.1.1"), "next")
      assert.strictEqual(await hit(limiter, "1.1.1.1"), "next")
      assert.strictEqual((await hit(limiter, "1.1.1.1")).status, 429)
      await new Promise((r) => setTimeout(r, 400))
      assert.strictEqual(await hit(limiter, "1.1.1.1"), "next")
    })

    it("a counter that lost its expiry gets one again", async () => {
      await client.set(`${root}ratelimit:lost:ip`, "7")
      const result = await store("lost").increment("ip", 60000)
      assert.strictEqual(result.count, 8)
      assert.ok((await client.pttl(`${root}ratelimit:lost:ip`)) > 0)
    })

    it("cache: set / get / TTL / forever under its prefix", async () => {
      const cache = new CacheAccessor()
      cache.useClient(client, { prefix: `${root}cache:` })
      await cache.set("a", { x: 1 }, "1 minute")
      await cache.set("f", 1, "forever")
      assert.deepStrictEqual(await cache.get("a"), { x: 1 })
      const ttl = await cache.ttl("a")
      assert.ok(ttl > 0 && ttl <= 60)
      assert.strictEqual(await cache.ttl("f"), -1)
    })

    it("cache clear never touches the rate limit counters", async () => {
      const cache = new CacheAccessor()
      // Its own root (the other tests' keys stay out of the count, whatever the order), and a cache prefix that
      // contains the rate limit namespace: clear must still skip the counters
      const own = `${root}clear:`
      cache.useClient(client, { prefix: own })
      await store("kept", `${own}ratelimit:`).increment("ip", 60000)
      await cache.set("page:1", "x")
      await cache.set("page:2", "y")
      assert.strictEqual(await cache.clear("*"), 2)
      const left = await ownKeys()
      assert.ok(left.includes(`${own}ratelimit:kept:ip`), left.join(", "))
      assert.ok(!left.some((k) => k.startsWith(`${own}page:`)))
    })

    it("a stalled Redis (CLIENT PAUSE): misses within the timeout, the late SET is deleted after the probe", async () => {
      const cache = new CacheAccessor()
      cache.useClient(client, { prefix: `${root}stall:`, probeInterval: 200 })
      await cache.set("k", "old")
      // From another connection: CLIENT PAUSE holds every client's commands (reads included) for 1.5 s
      const admin = client.duplicate()
      await admin.call("CLIENT", "PAUSE", "1500")
      try {
        let started = Date.now()
        await cache.set("k", "new") // times out; Redis applies it when the pause ends
        assert.ok(Date.now() - started < 600, `SET answered after ${Date.now() - started} ms`)
        started = Date.now()
        assert.strictEqual(await cache.get("k"), null) // outage: at once
        assert.ok(Date.now() - started < 50, `GET answered after ${Date.now() - started} ms`)

        await new Promise((r) => setTimeout(r, 2500)) // pause over, the probe ends the outage
        assert.strictEqual(await cache.get("k"), null) // the late "new" was deleted: a miss, not stale data
        await cache.set("k", "fresh")
        assert.strictEqual(await cache.get("k"), "fresh")
      } finally {
        await admin.quit()
      }
    })

    it("F29: after an outage, reads answer misses until the missed deletes are replayed", async () => {
      // Its own connection: its del is slowed down to hold the replay in flight
      const own = client.duplicate()
      if (own.status !== "ready") await new Promise((r) => own.once("ready", r))
      const cache = new CacheAccessor()
      cache.useClient(own, { prefix: `${root}f29:`, probeInterval: 100 })
      await cache.set("a", "stale")
      await cache.set("b", "kept")
      const admin = client.duplicate()
      const del = own.del.bind(own)
      let replaying = false
      ;(own as Any).del = async (...keys: string[]) => {
        replaying = true
        await new Promise((r) => setTimeout(r, 120)) // under the 200 ms command timeout (else the replay fails)
        const deleted = await (del as Any)(...keys)
        replaying = false
        return deleted
      }
      try {
        await admin.call("CLIENT", "PAUSE", "600")
        assert.strictEqual(await cache.get("a"), null) // times out: outage
        await cache.delete("a") // during the outage: queued
        const started = Date.now()
        while (!replaying && Date.now() - started < 3000) await new Promise((r) => setTimeout(r, 10))
        assert.ok(replaying, "the probe started the replay")
        assert.strictEqual(await cache.get("a"), null) // before: "stale", served while the DEL was in flight
        assert.strictEqual(await cache.get("b"), null)
        while (replaying) await new Promise((r) => setTimeout(r, 10))
        await new Promise((r) => setTimeout(r, 20))
        assert.strictEqual(await cache.get("a"), null)
        assert.strictEqual(await cache.get("b"), "kept")
      } finally {
        await admin.quit()
        await own.quit()
      }
    })

    it("F28: slice.invalidateEntry / invalidateCache(slice.keyOf(...)) delete the entry the hook stored", async () => {
      // Slices use the shared accessor
      cacheManager.cacheAccessor.useClient(client, { prefix: `${root}slice:` })
      const slice = cacheManager.createCacheSlice({
        name: "post",
        keysPrefix: "v1",
        DefaultTTL: "1 minute",
        schema: { allPosts: { keyBuilder: () => "all" }, byId: { keyBuilder: (id: Any) => String(id) } }
      })
      await (await slice.hooks.useAllPostsCache()).setCachedData(["a"])
      await (await slice.hooks.useByIdCache(42)).setCachedData({ id: 42 })
      const sliceKeys = async () => (await ownKeys()).filter((k) => k.startsWith(`${root}slice:`))
      assert.deepStrictEqual(await sliceKeys(), [`${root}slice:v1:post:42`, `${root}slice:v1:post:all`])

      assert.strictEqual(await slice.invalidateEntry("allPosts"), 1)
      assert.strictEqual(await cacheManager.invalidateCache(slice.keyOf("byId", 42)), 1)
      assert.deepStrictEqual(await sliceKeys(), [])
      assert.strictEqual((await slice.hooks.useAllPostsCache()).cachedData, null)
    })
  })
}
