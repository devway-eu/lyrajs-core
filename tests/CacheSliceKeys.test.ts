import { before, beforeEach, describe, it } from "node:test"
import * as assert from "node:assert"

import { FakeRedis } from "./helpers/fakeRedis.ts"

/**
 * F28: a slice's hook stores its value under `[keysPrefix:]<slice name>:<keyBuilder(args)>`, while
 * `schemas.x.keyBuilder(args)` answers only its own part, so `invalidateCache(slice.schemas.x.keyBuilder(...))` deleted
 * nothing. `slice.keyOf(name, ...args)` answers the hook's full key, `slice.invalidateEntry(name, ...args)` deletes it.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
let cache: Any
let createCacheSlice: Any
let invalidateCache: Any
let redis: FakeRedis

before(async () => {
  const cacheManager = await import("../src/cacheManager/index.ts")
  cache = cacheManager.cacheAccessor
  createCacheSlice = cacheManager.createCacheSlice
  invalidateCache = cacheManager.invalidateCache
  cacheManager.CacheAccessor.enable()
})

beforeEach(() => {
  redis = new FakeRedis()
  cache.useClient(redis)
})

const postSlice = (keysPrefix?: string) =>
  createCacheSlice({
    name: "post",
    keysPrefix,
    DefaultTTL: "1 hour",
    schema: {
      allPosts: { keyBuilder: () => "all" },
      byId: { keyBuilder: (id: Any, lang: Any) => `${id}:${lang ?? "en"}` }
    }
  })

describe("F28: keyOf answers the hook's full key", () => {
  for (const keysPrefix of [undefined, "v2"]) {
    it(`equals the hook's dataKey (keysPrefix ${JSON.stringify(keysPrefix)})`, async () => {
      const slice = postSlice(keysPrefix)
      const all = await slice.hooks.useAllPostsCache()
      const one = await slice.hooks.useByIdCache(42, "fr")
      assert.strictEqual(slice.keyOf("allPosts"), all.dataKey)
      assert.strictEqual(slice.keyOf("byId", 42, "fr"), one.dataKey)
      assert.strictEqual(slice.keyOf("byId", 42, "fr"), keysPrefix ? "v2:post:42:fr" : "post:42:fr")
    })
  }

  it("refuses an unknown schema name", () => {
    assert.throws(() => postSlice().keyOf("nope"), /Cache slice "post": no schema "nope" \(allPosts, byId\)/)
  })
})

describe("F28: invalidateEntry deletes the entry the hook stored", () => {
  for (const keysPrefix of [undefined, "v2"]) {
    it(`only that entry (keysPrefix ${JSON.stringify(keysPrefix)})`, async () => {
      const slice = postSlice(keysPrefix)
      await (await slice.hooks.useAllPostsCache()).setCachedData(["a"])
      await (await slice.hooks.useByIdCache(42, "fr")).setCachedData({ id: 42 })
      await (await slice.hooks.useByIdCache(43, "fr")).setCachedData({ id: 43 })

      assert.strictEqual(await slice.invalidateEntry("allPosts"), 1)
      assert.strictEqual(await slice.invalidateEntry("byId", 42, "fr"), 1)

      assert.strictEqual((await slice.hooks.useAllPostsCache()).cachedData, null)
      assert.strictEqual((await slice.hooks.useByIdCache(42, "fr")).cachedData, null)
      assert.deepStrictEqual((await slice.hooks.useByIdCache(43, "fr")).cachedData, { id: 43 })
    })
  }

  it("invalidateCache(slice.keyOf(...)) deletes it too", async () => {
    const slice = postSlice()
    await (await slice.hooks.useAllPostsCache()).setCachedData(["a"])
    assert.strictEqual(await invalidateCache(slice.keyOf("allPosts")), 1)
    assert.strictEqual((await slice.hooks.useAllPostsCache()).cachedData, null)
  })

  it("unchanged: invalidateCache(schemas.x.keyBuilder()) and slice.invalidate(key) take the key as given", async () => {
    const slice = postSlice()
    await (await slice.hooks.useAllPostsCache()).setCachedData(["a"])
    await cache.set("all", "a plain key")
    assert.strictEqual(await invalidateCache(slice.schemas.allPosts.keyBuilder()), 1)
    assert.deepStrictEqual(redis.keys(), ["lyra:cache:post:all"])
    assert.strictEqual(await slice.invalidate("post:all"), 1)
    assert.deepStrictEqual(redis.keys(), [])
  })
})
