import { CacheAccessor, cacheAccessor, CacheClient } from "@/core/cacheManager/CacheAccessor"

/**
 * Result of counting one hit in a fixed window
 */
export interface RateLimitHit {
  /** Hits in the current window, this one included */
  count: number
  /** When the current window ends (ms since epoch) */
  resetTime: number
}

/**
 * Where rateLimit() keeps its counters (fixed window)
 * Methods may answer synchronously or with a promise.
 */
export interface RateLimitStore {
  /** Counts one hit for `key`; the first hit of a window starts it, for `windowMs` */
  increment(key: string, windowMs: number): RateLimitHit | Promise<RateLimitHit>
  /** Forgets one key */
  reset(key: string): void | Promise<void>
  /** Forgets every key of this store */
  resetAll(): void | Promise<void>
}

/**
 * In-memory store (default): counters of one process, lost on restart
 */
export class MemoryRateLimitStore implements RateLimitStore {
  private store: Map<string, RateLimitHit> = new Map()
  private cleanupInterval: NodeJS.Timeout

  constructor() {
    // Cleanup expired entries every minute; unref'd so it doesn't keep the process alive
    this.cleanupInterval = setInterval(() => {
      const now = Date.now()
      for (const [key, value] of this.store.entries()) {
        if (now > value.resetTime) this.store.delete(key)
      }
    }, 60000)
    this.cleanupInterval.unref?.()
  }

  increment(key: string, windowMs: number): RateLimitHit {
    const now = Date.now()
    const existing = this.store.get(key)

    if (existing && now < existing.resetTime) {
      existing.count++
      return { ...existing }
    }
    const entry = { count: 1, resetTime: now + windowMs }
    this.store.set(key, entry)
    return { ...entry }
  }

  reset(key: string): void {
    this.store.delete(key)
  }

  resetAll(): void {
    this.store.clear()
  }

  destroy(): void {
    clearInterval(this.cleanupInterval)
    this.store.clear()
  }
}

/**
 * Atomic fixed window: INCR, start the window on the first hit (or if the key lost its expiry), answer the time left
 */
const INCREMENT_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
local ttl = redis.call('PTTL', KEYS[1])
if count == 1 or ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {count, ttl}
`

const PREFIX_PATTERN = /^[A-Za-z0-9_.-]+$/
const usedPrefixes = new Set<string>()

export interface RedisRateLimitStoreOptions {
  /**
   * Name of this limiter's counters (required, unique): keys are `<namespace><prefix>:<key>`.
   * Several limiters on one Redis keyed on the same thing (an IP) would otherwise add up each other's counts.
   */
  prefix: string
  /**
   * Redis client (ioredis), or a function answering it. Default: the cache manager's client
   * (app.useCacheManager() and config/redis.yaml), looked up at the first hit.
   */
  client?: CacheClient | (() => CacheClient | null)
  /** Key namespace (default "lyra:ratelimit:"), kept out of the cache manager's clear() */
  namespace?: string
}

/**
 * Redis store: counters shared by every API process, kept across restarts (as long as Redis keeps them)
 * One atomic script per hit. Pair it with rateLimit's onStoreError for Redis outages.
 * @example
 * const signInLimit = rateLimit({
 *   windowMs: 15 * 60 * 1000,
 *   max: 5,
 *   store: new RedisRateLimitStore({ prefix: "sign-in" })
 * })
 */
export class RedisRateLimitStore implements RateLimitStore {
  private readonly keyPrefix: string
  private readonly clientSource: () => CacheClient | null

  constructor(options: RedisRateLimitStoreOptions) {
    const { prefix, client, namespace = "lyra:ratelimit:" } = (options || {}) as RedisRateLimitStoreOptions
    if (prefix === undefined || prefix === null || prefix === "") {
      throw new Error("RedisRateLimitStore: a prefix is required (one per limiter)")
    }
    if (typeof prefix !== "string" || !PREFIX_PATTERN.test(prefix)) {
      throw new Error(`RedisRateLimitStore: invalid prefix ${JSON.stringify(prefix)} (letters, digits, _ . -)`)
    }
    if (typeof namespace !== "string" || namespace === "" || /[*?[\]]/.test(namespace)) {
      throw new Error(`RedisRateLimitStore: invalid namespace ${JSON.stringify(namespace)}`)
    }

    this.keyPrefix = `${namespace}${prefix}:`
    if (usedPrefixes.has(this.keyPrefix)) {
      throw new Error(`RedisRateLimitStore: prefix "${prefix}" is already used by another limiter`)
    }
    usedPrefixes.add(this.keyPrefix)
    CacheAccessor.reservePrefix(namespace)

    this.clientSource =
      typeof client === "function" ? client : client ? () => client : () => cacheAccessor.getClient()
  }

  private client(): CacheClient {
    const client = this.clientSource()
    if (!client) {
      throw new Error("RedisRateLimitStore: no Redis client (call app.useCacheManager() or pass a client)")
    }
    return client
  }

  async increment(key: string, windowMs: number): Promise<RateLimitHit> {
    const result = (await this.client().eval(INCREMENT_SCRIPT, 1, this.keyPrefix + key, String(windowMs))) as [number, number]
    const count = Number(result[0])
    const ttl = Number(result[1])
    return { count, resetTime: Date.now() + (ttl > 0 ? ttl : windowMs) }
  }

  async reset(key: string): Promise<void> {
    await this.client().del(this.keyPrefix + key)
  }

  async resetAll(): Promise<void> {
    const client = this.client()
    let cursor = "0"
    do {
      const [next, keys] = (await client.scan(cursor, "MATCH", `${this.keyPrefix}*`, "COUNT", 500)) as [string, string[]]
      cursor = String(next)
      if (keys.length > 0) await client.del(...keys)
    } while (cursor !== "0")
  }
}
