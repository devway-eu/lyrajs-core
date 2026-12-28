import { CacheAccessor, cacheAccessor } from "../cacheManager/CacheAccessor.js";
/**
 * In-memory store (default): counters of one process, lost on restart
 */
export class MemoryRateLimitStore {
    constructor() {
        var _a, _b;
        this.store = new Map();
        // Cleanup expired entries every minute; unref'd so it doesn't keep the process alive
        this.cleanupInterval = setInterval(() => {
            const now = Date.now();
            for (const [key, value] of this.store.entries()) {
                if (now > value.resetTime)
                    this.store.delete(key);
            }
        }, 60000);
        (_b = (_a = this.cleanupInterval).unref) === null || _b === void 0 ? void 0 : _b.call(_a);
    }
    increment(key, windowMs) {
        const now = Date.now();
        const existing = this.store.get(key);
        if (existing && now < existing.resetTime) {
            existing.count++;
            return { ...existing };
        }
        const entry = { count: 1, resetTime: now + windowMs };
        this.store.set(key, entry);
        return { ...entry };
    }
    reset(key) {
        this.store.delete(key);
    }
    resetAll() {
        this.store.clear();
    }
    destroy() {
        clearInterval(this.cleanupInterval);
        this.store.clear();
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
`;
const PREFIX_PATTERN = /^[A-Za-z0-9_.-]+$/;
const usedPrefixes = new Set();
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
export class RedisRateLimitStore {
    constructor(options) {
        const { prefix, client, namespace = "lyra:ratelimit:" } = (options || {});
        if (prefix === undefined || prefix === null || prefix === "") {
            throw new Error("RedisRateLimitStore: a prefix is required (one per limiter)");
        }
        if (typeof prefix !== "string" || !PREFIX_PATTERN.test(prefix)) {
            throw new Error(`RedisRateLimitStore: invalid prefix ${JSON.stringify(prefix)} (letters, digits, _ . -)`);
        }
        if (typeof namespace !== "string" || namespace === "" || /[*?[\]]/.test(namespace)) {
            throw new Error(`RedisRateLimitStore: invalid namespace ${JSON.stringify(namespace)}`);
        }
        this.keyPrefix = `${namespace}${prefix}:`;
        if (usedPrefixes.has(this.keyPrefix)) {
            throw new Error(`RedisRateLimitStore: prefix "${prefix}" is already used by another limiter`);
        }
        usedPrefixes.add(this.keyPrefix);
        CacheAccessor.reservePrefix(namespace);
        this.clientSource =
            typeof client === "function" ? client : client ? () => client : () => cacheAccessor.getClient();
    }
    client() {
        const client = this.clientSource();
        if (!client) {
            throw new Error("RedisRateLimitStore: no Redis client (call app.useCacheManager() or pass a client)");
        }
        return client;
    }
    async increment(key, windowMs) {
        const result = (await this.client().eval(INCREMENT_SCRIPT, 1, this.keyPrefix + key, String(windowMs)));
        const count = Number(result[0]);
        const ttl = Number(result[1]);
        return { count, resetTime: Date.now() + (ttl > 0 ? ttl : windowMs) };
    }
    async reset(key) {
        await this.client().del(this.keyPrefix + key);
    }
    async resetAll() {
        const client = this.client();
        let cursor = "0";
        do {
            const [next, keys] = (await client.scan(cursor, "MATCH", `${this.keyPrefix}*`, "COUNT", 500));
            cursor = String(next);
            if (keys.length > 0)
                await client.del(...keys);
        } while (cursor !== "0");
    }
}
//# sourceMappingURL=rateLimitStores.js.map