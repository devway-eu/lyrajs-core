import { after, before, beforeEach, describe, it } from "node:test"
import * as assert from "node:assert"

import { FakeRedis } from "./helpers/fakeRedis.ts"
import { enterTmpProject } from "./helpers/tmpProject.ts"

/**
 * Cache timeouts: each operation has a time limit (commandTimeout, default 200 ms; redis.yaml command_timeout),
 * then a circuit breaker: after a timeout or a failure the cache is in outage (immediate misses, deletes queued),
 * one probe command about every probeInterval (default 1 s), and the outage ends on the first success (the probe,
 * or ioredis' "ready"). A client that isn't ready answers misses without sending anything. A write that timed out
 * may land late: its key is queued for deletion. A Redis error reply is not an outage. disconnect() and app.close()
 * end even when Redis stalls.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
let leave: () => void
let cache: Any
let CacheAccessor: Any
let logger: Any
let logs: { level: string; message: string }[] = []
let redis: FakeRedis

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const warnings = () => logs.filter((l) => l.level === "warn").map((l) => l.message)
const timed = async <T>(fn: () => Promise<T>) => {
  const started = Date.now()
  const value = await fn()
  return { value, ms: Date.now() - started }
}
/** Pending after `ms`: the operation doesn't answer by itself */
const stillPending = async (promise: Promise<unknown>, ms: number) =>
  (await Promise.race([promise.then(() => "answered"), sleep(ms).then(() => "pending")])) === "pending"

before(async () => {
  leave = enterTmpProject()
  const cacheManager = await import("../src/cacheManager/index.ts")
  cache = cacheManager.cacheAccessor
  CacheAccessor = cacheManager.CacheAccessor
  ;({ logger } = await import("../src/logger/index.ts"))
  for (const level of ["error", "warn", "info", "success", "debug"]) {
    logger[level] = (message: string) => logs.push({ level, message: String(message) })
  }
  CacheAccessor.enable()
})

after(() => leave?.())

beforeEach(() => {
  logs = []
  redis = new FakeRedis()
  cache.useClient(redis, { probeInterval: 100 })
})

describe("a stalled Redis (connected, not answering)", () => {
  it("reads answer a miss within the timeout (default 200 ms)", async () => {
    await cache.set("a", 1)
    redis.hang()
    const { value, ms } = await timed(() => cache.get("a"))
    assert.strictEqual(value, null)
    assert.ok(ms >= 150 && ms < 600, `${ms} ms`)
    assert.strictEqual(await cache.exists("a"), false)
    assert.strictEqual(await cache.ttl("a"), -2)
  })

  it("circuit breaker: only the first operation waits, the next ones answer at once without sending", async () => {
    redis.hang()
    await cache.get("a") // waits the timeout, opens the outage
    const sent = redis.commands.length
    const { ms } = await timed(async () => {
      for (let i = 0; i < 20; i++) await cache.get(`k${i}`)
      await cache.set("x", 1)
      await cache.exists("x")
    })
    assert.ok(ms < 50, `${ms} ms for 22 operations`)
    assert.ok(redis.commands.length - sent <= 1, `${redis.commands.length - sent} commands sent (a probe at most)`)
  })

  it("one warning per outage", async () => {
    redis.hang()
    await cache.get("a")
    await cache.get("b")
    await cache.delete("c")
    assert.strictEqual(warnings().length, 1, warnings().join("\n"))
    assert.match(warnings()[0], /200 ms|timed out|no answer/i)
  })

  it("the probe ends the outage without any 'ready' event; warnings come back for the next outage", async () => {
    await cache.set("a", { v: 1 })
    redis.hang()
    await cache.get("a")
    redis.recover() // no "ready": only the probe can notice
    await sleep(350)
    assert.deepStrictEqual(await cache.get("a"), { v: 1 })
    assert.ok(logs.some((l) => /back/i.test(l.message)), JSON.stringify(logs))

    redis.hang()
    await cache.get("a")
    assert.strictEqual(warnings().length, 2, warnings().join("\n"))
  })

  it("probes: about one command per probeInterval during the outage", async () => {
    redis.hang()
    await cache.get("a")
    const sent = redis.commands.length
    await sleep(550)
    const probes = redis.commands.length - sent
    // Each probe waits its timeout (200 ms), the next one starts 100 ms after: at ~100 and ~400 ms
    assert.ok(probes >= 1 && probes <= 2, `${probes} probes in 550 ms (interval 100 ms after each 200 ms probe)`)
  })

  it("a timed-out SET may land late: its key is deleted when the outage ends (a miss, never stale data)", async () => {
    await cache.set("profile", { name: "old" })
    redis.hang()
    await cache.set("profile", { name: "new" }) // times out, applied later
    await cache.delete("other") // during the outage: queued
    redis.recover() // the late SET lands now
    await sleep(350)
    assert.ok(!redis.keys().includes("lyra:cache:profile"), redis.keys().join(", "))
    assert.ok(!redis.keys().includes("lyra:cache:other"))
  })

  it("a timed-out DEL is queued and replayed", async () => {
    await cache.set("a", 1)
    redis.hang()
    await cache.delete("a")
    redis.comeBack() // ioredis "ready"; the pending DEL is dropped in this fake
    await sleep(20)
    assert.ok(!redis.keys().includes("lyra:cache:a"))
  })

  it("clear(): each SCAN / DEL page has the timeout", async () => {
    await cache.set("a", 1)
    redis.hang()
    const { value, ms } = await timed(() => cache.clear("*"))
    assert.strictEqual(value, 0)
    assert.ok(ms < 600, `${ms} ms`)
  })
})

describe("F29: after an outage, the missed deletes are replayed before reads resume", () => {
  /** Holds the client's DEL commands until open() (the replay "in flight"); fail() makes the next held one reject */
  const gateDel = () => {
    const original = redis.del.bind(redis)
    let release!: () => void
    let opened = new Promise<void>((r) => (release = r))
    let failNext = false
    let held = 0
    redis.del = (async (...keys: string[]) => {
      held++
      await opened
      if (failNext) {
        failNext = false
        throw new Error("Connection is closed.")
      }
      return original(...keys)
    }) as typeof redis.del
    return {
      open: () => release(),
      fail: () => (failNext = true),
      reset: () => (opened = new Promise<void>((r) => (release = r))),
      held: () => held
    }
  }

  /** An outage started by a read on a client that went down, with "a" deleted during it (queued) */
  const outageWithQueuedDelete = async () => {
    await cache.set("a", "stale")
    await cache.set("b", "kept")
    redis.goDown()
    assert.strictEqual(await cache.get("a"), null)
    await cache.delete("a")
  }

  it("a read during the replay answers a miss without reaching Redis; reads resume once it's done", async () => {
    await outageWithQueuedDelete()
    const gate = gateDel()
    redis.comeBack() // "ready": the replay starts, its DEL held
    await sleep(5)
    assert.strictEqual(gate.held(), 1)
    const sent = redis.commands.length
    assert.strictEqual(await cache.get("a"), null) // before: "stale", the invalidated value served once more
    assert.strictEqual(await cache.get("b"), null)
    assert.strictEqual(redis.commands.length, sent, "nothing sent while the replay runs")
    gate.open()
    await sleep(5)
    assert.strictEqual(await cache.get("a"), null)
    assert.strictEqual(await cache.get("b"), "kept")
    assert.ok(logs.some((l) => l.level === "info" && /Redis is back/.test(l.message)))
  })

  it("a delete sent during the replay is replayed too before reads resume", async () => {
    await outageWithQueuedDelete()
    const gate = gateDel()
    redis.comeBack()
    await sleep(5)
    await cache.delete("b") // during the replay: queued
    gate.open()
    await sleep(10)
    assert.strictEqual(gate.held(), 2)
    assert.strictEqual(await cache.get("b"), null)
    assert.deepStrictEqual(redis.keys(), [])
  })

  it("a replay that fails keeps the outage on (reads miss) and the keys; the next probe replays them", async () => {
    await outageWithQueuedDelete()
    const gate = gateDel()
    gate.fail()
    redis.comeBack()
    await sleep(5)
    gate.open() // the replay fails
    await sleep(5)
    const sent = redis.commands.length
    assert.strictEqual(await cache.get("b"), null)
    assert.strictEqual(redis.commands.length, sent, "still in outage")
    await sleep(250) // the probe (interval 100 ms) succeeds and replays
    assert.ok(!redis.keys().includes("lyra:cache:a"), redis.keys().join(", "))
    assert.strictEqual(await cache.get("b"), "kept")
  })

  it("two ends at once (the probe and the client's ready) replay once", async () => {
    await outageWithQueuedDelete()
    const gate = gateDel()
    redis.comeBack()
    redis.comeBack()
    await sleep(5)
    gate.open()
    await sleep(10)
    assert.strictEqual(gate.held(), 1)
    assert.strictEqual(logs.filter((l) => /Redis is back/.test(l.message)).length, 1)
  })
})

describe("a client that isn't ready (reconnecting)", () => {
  it("answers misses at once, sends nothing, queues deletes", async () => {
    await cache.set("a", 1)
    redis.status = "reconnecting"
    const sent = redis.commands.length
    const { value, ms } = await timed(() => cache.get("a"))
    assert.strictEqual(value, null)
    assert.ok(ms < 20, `${ms} ms`)
    await cache.delete("a")
    assert.strictEqual(redis.commands.length, sent)
    redis.comeBack()
    await sleep(20)
    assert.deepStrictEqual(redis.keys(), [])
  })
})

describe("options", () => {
  it("commandTimeout: a number, a string of digits (redis.yaml command_timeout), 0 / null for no limit", async () => {
    cache.useClient(redis, { commandTimeout: "50" })
    redis.hang()
    const { ms } = await timed(() => cache.get("a"))
    assert.ok(ms < 150, `${ms} ms with 50`)

    redis = new FakeRedis()
    cache.useClient(redis, { commandTimeout: 0 })
    redis.hang()
    assert.ok(await stillPending(cache.get("a"), 300))
    redis.recover()
  })

  it("invalid values throw", () => {
    for (const commandTimeout of [-1, "abc", 1.5]) {
      assert.throws(() => CacheAccessor.enable({ commandTimeout }), /commandTimeout/)
    }
    assert.throws(() => CacheAccessor.enable({ probeInterval: 0 }), /probeInterval/)
    CacheAccessor.enable()
  })
})

describe("a Redis error reply is not an outage", () => {
  it("the operation answers its fallback, the next one is sent as usual", async () => {
    redis.failNext("WRONGTYPE Operation against a key holding the wrong kind of value")
    assert.strictEqual(await cache.increment("a"), 0)
    const sent = redis.commands.length
    await cache.set("b", 1)
    assert.strictEqual(redis.commands.length, sent + 1)
    assert.strictEqual(await cache.get("b"), 1)
    assert.ok(warnings().some((w) => /WRONGTYPE/.test(w)))
    assert.ok(!warnings().some((w) => /unreachable/i.test(w)))
  })
})

describe("shutdown never hangs on a stalled Redis", () => {
  it("disconnect(): QUIT, then a forced disconnect", async () => {
    redis.hang()
    const { ms } = await timed(() => cache.disconnect())
    assert.ok(ms < 1500, `${ms} ms`)
    assert.strictEqual(redis.disconnected, true)
  })

  it("app.close() ends", async () => {
    const { createServer } = await import("../src/server/LyraServer.ts")
    const app = createServer()
    await app.listen(0)
    redis.hang()
    const { ms } = await timed(() => app.close({ timeout: 100 }))
    assert.ok(ms < 2000, `${ms} ms`)
  })
})
