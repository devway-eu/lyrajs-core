import { Redis } from "ioredis";
import { Config } from "../config/Config.js";
import { logger } from "../logger/index.js";
import { buildRedisOptions } from "./redisOptions.js";
/** The operation got no answer in time (Redis stalled) */
class CacheTimeoutError extends Error {
    constructor(ms) {
        super(`no answer within ${ms} ms`);
        this.name = "CacheTimeoutError";
    }
}
/** A Redis error reply (WRONGTYPE, ERR...): the server answered, it isn't an outage */
const isReplyError = (error) => error instanceof Error && (error.name === "ReplyError" || /^[A-Z][A-Z_]+ /.test(error.message));
const withTimeout = (promise, ms) => {
    if (!Number.isFinite(ms))
        return promise;
    return new Promise((resolve, reject) => {
        var _a;
        const timer = setTimeout(() => reject(new CacheTimeoutError(ms)), ms);
        (_a = timer.unref) === null || _a === void 0 ? void 0 : _a.call(timer);
        promise.then((value) => {
            clearTimeout(timer);
            resolve(value);
        }, (error) => {
            clearTimeout(timer);
            reject(error);
        });
    });
};
const DEFAULT_OPTIONS = {
    prefix: "lyra:cache:",
    onReconnect: "replay",
    replayQueueSize: 1000,
    commandTimeout: 200,
    probeInterval: 1000
};
/** A non-negative integer given as a number or a string of digits (redis.yaml values are strings) */
const toMilliseconds = (value, name, min) => {
    const parsed = typeof value === "number" ? value : /^\d+$/.test(String(value).trim()) ? Number(value) : NaN;
    if (!Number.isSafeInteger(parsed) || parsed < min) {
        throw new Error(`Cache manager: invalid ${name} ${JSON.stringify(value)} (milliseconds, an integer >= ${min})`);
    }
    return parsed;
};
const RECONNECT_MODES = ["replay", "clear", "none"];
const SCAN_COUNT = 500;
const resolveOptions = (options) => {
    const resolved = { ...DEFAULT_OPTIONS };
    if (options.prefix !== undefined && options.prefix !== null) {
        if (typeof options.prefix !== "string" || options.prefix === "" || /[*?[\]]/.test(options.prefix)) {
            throw new Error(`Cache manager: invalid prefix ${JSON.stringify(options.prefix)} (a non-empty string without * ? [ ])`);
        }
        resolved.prefix = options.prefix;
    }
    if (options.onReconnect !== undefined && options.onReconnect !== null) {
        if (!RECONNECT_MODES.includes(options.onReconnect)) {
            throw new Error(`Cache manager: invalid onReconnect ${JSON.stringify(options.onReconnect)} ("replay", "clear" or "none")`);
        }
        resolved.onReconnect = options.onReconnect;
    }
    if (options.replayQueueSize !== undefined && options.replayQueueSize !== null) {
        const size = Number(options.replayQueueSize);
        if (!Number.isSafeInteger(size) || size < 0) {
            throw new Error(`Cache manager: invalid replayQueueSize ${JSON.stringify(options.replayQueueSize)}`);
        }
        resolved.replayQueueSize = size;
    }
    if (options.commandTimeout === null) {
        resolved.commandTimeout = Infinity;
    }
    else if (options.commandTimeout !== undefined && options.commandTimeout !== "") {
        const ms = toMilliseconds(options.commandTimeout, "commandTimeout", 0);
        resolved.commandTimeout = ms === 0 ? Infinity : ms;
    }
    if (options.probeInterval !== undefined && options.probeInterval !== null && options.probeInterval !== "") {
        resolved.probeInterval = toMilliseconds(options.probeInterval, "probeInterval", 1);
    }
    return resolved;
};
const TTL_UNITS = {
    second: 1,
    minute: 60,
    hour: 3600,
    day: 86400,
    week: 604800,
    month: 2592000, // 30 days
    year: 31536000 // 365 days
};
/**
 * CacheAccessor
 * Redis-backed cache used by cache slices (createCacheSlice) and available directly as `cacheAccessor`.
 * - Every key is stored under the cache prefix ("lyra:cache:" by default).
 * - Operations never throw: when Redis is unreachable they answer a miss / their fallback value, and one warning is
 *   logged per outage. Deletes that fail are kept and replayed when Redis returns (see CacheReconnectMode).
 * - Each operation has a time limit (commandTimeout, default 200 ms). A timeout, a failure or a client that isn't
 *   ready starts an outage (circuit breaker): operations answer at once without sending anything, deletes are
 *   queued, one probe command is sent about every probeInterval (default 1 s), and the first success (the probe, or
 *   the client's "ready") ends it. A write that timed out may still land: its key is queued for deletion.
 * - When the cache manager is not enabled (app.useCacheManager()), operations are silent no-ops.
 */
export class CacheAccessor {
    constructor() {
        this.cache = null;
        this.initialized = false;
        this.options = { ...DEFAULT_OPTIONS };
        this.outage = false;
        /** An end of outage (replay / clear) is running: a second one (the probe and "ready" together) waits for it */
        this.ending = false;
        this.pendingDeletes = new Set();
        this.replayOverflowed = false;
        this.probeTimer = null;
        // Don't initialize Redis in constructor - wait for explicit enablement
    }
    /**
     * Enables the cache manager (called by app.useCacheManager())
     * @param {CacheManagerOptions} options - Overrides the cache settings of redis.yaml
     */
    static enable(options = {}) {
        resolveOptions(options); // validate early
        CacheAccessor.pendingOptions = options;
        CacheAccessor.enabled = true;
    }
    /** Disables the cache manager: operations become no-ops */
    static disable() {
        CacheAccessor.enabled = false;
    }
    static isEnabled() {
        return CacheAccessor.enabled;
    }
    /**
     * Declares a key prefix that clear() must never delete (used by RedisRateLimitStore for its counters)
     * @param {string} prefix - Key prefix
     */
    static reservePrefix(prefix) {
        CacheAccessor.reservedPrefixes.add(prefix);
    }
    /**
     * Uses a given Redis client (ioredis or compatible) instead of the one built from redis.yaml
     * @param {CacheClient} client - Connected client
     * @param {CacheManagerOptions} options - Cache settings (defaults for anything left out)
     */
    useClient(client, options = {}) {
        this.options = resolveOptions(options);
        this.attachClient(client);
    }
    /**
     * The Redis client the cache uses (null when the cache manager is not enabled)
     * Shared with RedisRateLimitStore by default.
     */
    getClient() {
        return this.getCache();
    }
    async initialize() {
        if (!CacheAccessor.enabled || this.initialized) {
            return { success: false };
        }
        try {
            this.initializeRedis();
        }
        catch (error) {
            return { success: false, error: error.message };
        }
        // Wait for Redis to be ready or error
        return new Promise((resolve) => {
            var _a;
            if (!this.cache) {
                resolve({ success: false });
                return;
            }
            const timeout = setTimeout(() => {
                resolve({ success: false, error: "Connection timeout" });
            }, 5000);
            (_a = timeout.unref) === null || _a === void 0 ? void 0 : _a.call(timeout);
            this.cache.once("ready", () => {
                clearTimeout(timeout);
                resolve({ success: true });
            });
            this.cache.once("error", (error) => {
                var _a, _b, _c, _d, _e, _f;
                clearTimeout(timeout);
                let errorMessage;
                if (((_a = error.message) === null || _a === void 0 ? void 0 : _a.includes("NOAUTH")) || ((_b = error.message) === null || _b === void 0 ? void 0 : _b.includes("AUTH")) || ((_c = error.command) === null || _c === void 0 ? void 0 : _c.name) === "auth") {
                    errorMessage = "Redis authentication failed (check credentials)";
                }
                else if (((_d = error.message) === null || _d === void 0 ? void 0 : _d.includes("ECONNREFUSED")) || error.code === "ECONNREFUSED") {
                    errorMessage = "Redis connection refused (check host/port or path)";
                }
                else if (((_e = error.message) === null || _e === void 0 ? void 0 : _e.includes("ENOENT")) || error.code === "ENOENT") {
                    errorMessage = "Redis socket not found (check path)";
                }
                else if (((_f = error.message) === null || _f === void 0 ? void 0 : _f.includes("ETIMEDOUT")) || error.code === "ETIMEDOUT") {
                    errorMessage = "Redis connection timeout (check host/port)";
                }
                else {
                    errorMessage = "Redis connection error";
                }
                resolve({ success: false, error: errorMessage });
            });
        });
    }
    initializeRedis() {
        if (this.initialized || !CacheAccessor.enabled) {
            return;
        }
        const config = (new Config().get("redis") || {});
        this.options = resolveOptions({
            prefix: config.cache_prefix || undefined,
            onReconnect: (config.on_reconnect || undefined),
            replayQueueSize: config.replay_queue_size === "" || config.replay_queue_size === undefined ? undefined : Number(config.replay_queue_size),
            commandTimeout: config.command_timeout === "" ? undefined : config.command_timeout,
            ...CacheAccessor.pendingOptions
        });
        const client = new Redis({
            ...buildRedisOptions(config),
            retryStrategy: (times) => Math.min(times * 50, 2000),
            maxRetriesPerRequest: 3,
            enableReadyCheck: true,
            lazyConnect: false
        });
        this.attachClient(client);
    }
    attachClient(client) {
        this.stopProbe();
        this.cache = client;
        this.initialized = true;
        this.outage = false;
        this.ending = false;
        this.pendingDeletes = new Set();
        this.replayOverflowed = false;
        // Errors are reported by initialize() and by the operations (one warning per outage)
        client.on("error", () => { });
        client.on("ready", () => {
            if (this.cache === client)
                void this.endOutage();
        });
    }
    getCache() {
        if (!CacheAccessor.enabled) {
            return null;
        }
        if (!this.initialized) {
            try {
                this.initializeRedis();
            }
            catch (error) {
                logger.warn(`Cache: Redis client not created (${error.message})`);
                return null;
            }
        }
        return this.cache;
    }
    key(key) {
        return `${this.options.prefix}${key}`;
    }
    /**
     * Starts an outage (one warning), unless already in one: operations answer at once, deletes are queued, a probe is
     * sent about every probeInterval
     */
    enterOutage(operation, error) {
        if (this.outage)
            return;
        this.outage = true;
        const message = error instanceof Error ? error.message : String(error);
        logger.warn(`Cache: Redis unreachable (${operation}: ${message}). Cache operations answer misses until it returns.`);
        this.startProbe();
    }
    /** The next probe, probeInterval after the previous one ended (never two at once) */
    startProbe() {
        var _a, _b;
        if (this.probeTimer || !this.outage)
            return;
        this.probeTimer = setTimeout(() => void this.probe(), this.options.probeInterval);
        (_b = (_a = this.probeTimer).unref) === null || _b === void 0 ? void 0 : _b.call(_a);
    }
    stopProbe() {
        if (this.probeTimer)
            clearTimeout(this.probeTimer);
        this.probeTimer = null;
    }
    /** One command; skipped while the client reconnects (its "ready" ends the outage then) */
    async probe() {
        this.probeTimer = null;
        const cache = this.cache;
        if (!this.outage || !cache)
            return;
        if (cache.status === undefined || cache.status === "ready") {
            try {
                await withTimeout(cache.exists(`${this.options.prefix}__probe__`), this.options.commandTimeout);
                await this.endOutage();
            }
            catch (_a) {
                // still unreachable: the next probe tries again
            }
        }
        this.startProbe();
    }
    /**
     * Redis answers again (the probe, or the client's "ready"): replay or clear as configured, then end the outage
     * The outage stays on until the replay (or the clear) is done: reads answer a miss and new deletes are queued, so a
     * read never gets a value one of the missed deletes is about to remove (F29). Deletes queued during the replay are
     * replayed in turn. A replay that fails keeps the outage on and its keys, and the probe tries again.
     */
    async endOutage() {
        if (!this.outage || this.ending)
            return;
        this.ending = true;
        this.stopProbe();
        const client = this.cache;
        try {
            let clear = this.options.onReconnect === "clear";
            for (;;) {
                const keys = [...this.pendingDeletes];
                const overflowed = this.replayOverflowed;
                this.pendingDeletes = new Set();
                this.replayOverflowed = false;
                try {
                    if (clear || (this.options.onReconnect === "replay" && overflowed)) {
                        if (overflowed) {
                            logger.warn("Cache: the replay queue overflowed during the outage, clearing the cache prefix instead");
                        }
                        await this.deleteMatching(`${this.options.prefix}*`);
                    }
                    else if (this.options.onReconnect === "replay" && keys.length > 0) {
                        await withTimeout(client.del(...keys), this.options.commandTimeout);
                    }
                }
                catch (error) {
                    if (this.cache !== client)
                        return;
                    if (this.options.onReconnect === "replay") {
                        // Keep them for the end of this new outage
                        if (overflowed)
                            this.replayOverflowed = true;
                        keys.forEach((k) => this.queueDelete(k));
                    }
                    // Still unreachable: one warning for this new outage, and the probe (the outage never ended in between)
                    this.outage = false;
                    this.enterOutage("reconnect", error);
                    return;
                }
                if (this.cache !== client)
                    return;
                clear = false;
                if (this.pendingDeletes.size === 0 && !this.replayOverflowed)
                    break;
            }
            this.outage = false;
            logger.info("Cache: Redis is back");
        }
        finally {
            if (this.cache === client)
                this.ending = false;
        }
    }
    /**
     * Runs one cache operation: at once with its fallback during an outage or while the client isn't ready, else with
     * the time limit. A timeout or a failure starts an outage; onFailure runs in both cases (e.g. queue a delete). A
     * Redis error reply only logs a warning.
     */
    async exec(operation, fallback, command, onFailure) {
        const cache = this.getCache();
        if (!cache)
            return fallback;
        if (!this.outage && cache.status !== undefined && cache.status !== "ready") {
            this.enterOutage(operation, new Error(`connection ${cache.status}`));
        }
        if (this.outage) {
            onFailure === null || onFailure === void 0 ? void 0 : onFailure();
            return fallback;
        }
        try {
            return await withTimeout(command(cache), this.options.commandTimeout);
        }
        catch (error) {
            if (isReplyError(error)) {
                logger.warn(`Cache: ${operation} failed (${error.message})`);
                return fallback;
            }
            this.enterOutage(operation, error);
            onFailure === null || onFailure === void 0 ? void 0 : onFailure();
            return fallback;
        }
    }
    queueDelete(fullKey) {
        if (this.replayOverflowed)
            return;
        if (this.pendingDeletes.has(fullKey))
            return;
        if (this.pendingDeletes.size >= this.options.replayQueueSize) {
            this.replayOverflowed = true;
            this.pendingDeletes.clear();
            return;
        }
        this.pendingDeletes.add(fullKey);
    }
    /** SCAN + DEL of the keys matching a full pattern, never the reserved prefixes; answers the count deleted */
    async deleteMatching(fullPattern) {
        const cache = this.cache;
        let cursor = "0";
        let deleted = 0;
        do {
            const timeout = this.options.commandTimeout;
            const [next, keys] = (await withTimeout(cache.scan(cursor, "MATCH", fullPattern, "COUNT", SCAN_COUNT), timeout));
            cursor = String(next);
            const deletable = keys.filter((k) => ![...CacheAccessor.reservedPrefixes].some((p) => k.startsWith(p)));
            if (deletable.length > 0)
                deleted += await withTimeout(cache.del(...deletable), timeout);
        } while (cursor !== "0");
        return deleted;
    }
    async get(key) {
        if (typeof key !== "string" && !Array.isArray(key))
            return null;
        return this.exec(typeof key === "string" ? "GET" : "MGET", null, async (cache) => {
            if (typeof key === "string") {
                const json = await cache.get(this.key(key));
                return json ? JSON.parse(json) : null;
            }
            const values = await cache.mget(key.map((k) => this.key(k)));
            return values.map((json) => (json ? JSON.parse(json) : null));
        });
    }
    /**
     * Stores a value (JSON-encoded)
     * @param {string} key - Key (under the cache prefix)
     * @param {T} value - Value
     * @param {number | string} ttl - Seconds (positive integer), a string ("10 minutes", "6 months"), "forever" or -1
     *   for no expiry; left out: no expiry. An invalid TTL logs a warning and nothing is stored.
     */
    async set(key, value, ttl) {
        if (!this.getCache())
            return;
        let ttlSeconds;
        try {
            ttlSeconds = ttl === undefined || ttl === null ? -1 : typeof ttl === "string" ? this.strToTTL(ttl) : this.checkTTL(ttl);
        }
        catch (error) {
            logger.warn(`Cache: ${error.message} for key "${key}", not cached`);
            return;
        }
        const fullKey = this.key(key);
        const serialized = JSON.stringify(value);
        await this.exec("SET", undefined, (cache) => (ttlSeconds === -1 ? cache.set(fullKey, serialized) : cache.setex(fullKey, ttlSeconds, serialized)), 
        // A SET that timed out may still land: the key is deleted when the outage ends (a miss, never stale data)
        () => {
            if (this.options.onReconnect === "replay")
                this.queueDelete(fullKey);
        });
    }
    /**
     * Deletes keys. While Redis is unreachable, the keys are kept and deleted when it returns (onReconnect "replay").
     * @returns {Promise<number>} - Number of keys deleted (0 while Redis is unreachable)
     */
    async delete(...keys) {
        if (keys.length === 0)
            return 0;
        const fullKeys = keys.map((k) => this.key(k));
        return this.exec("DEL", 0, (cache) => cache.del(...fullKeys), () => {
            if (this.options.onReconnect === "replay")
                fullKeys.forEach((k) => this.queueDelete(k));
        });
    }
    async exists(key) {
        return this.exec("EXISTS", false, async (cache) => (await cache.exists(this.key(key))) === 1);
    }
    /** @returns {Promise<number>} - The new value (0 while Redis is unreachable) */
    async increment(key, amount = 1) {
        return this.exec("INCRBY", 0, (cache) => cache.incrby(this.key(key), amount));
    }
    /** @returns {Promise<number>} - The new value (0 while Redis is unreachable) */
    async decrement(key, amount = 1) {
        return this.exec("DECRBY", 0, (cache) => cache.decrby(this.key(key), amount));
    }
    /**
     * Deletes the cache keys matching a pattern, under the cache prefix only (SCAN, never KEYS)
     * Never touches reserved prefixes (rate limit counters), even with a cache prefix that contains them.
     * The time limit applies to each SCAN / DEL page, not to the whole clear.
     * @param {string} pattern - Glob pattern relative to the cache prefix ("book:*", or "*" for the whole cache); required
     * @returns {Promise<number>} - Number of keys deleted
     */
    async clear(pattern) {
        if (!this.getCache())
            return 0;
        if (typeof pattern !== "string" || pattern === "") {
            logger.warn('Cache: clear() needs a pattern ("*" for the whole cache), nothing deleted');
            return 0;
        }
        // Each page has its own limit: no total limit here
        const cache = this.cache;
        if (!this.outage && cache.status !== undefined && cache.status !== "ready") {
            this.enterOutage("CLEAR", new Error(`connection ${cache.status}`));
        }
        if (this.outage)
            return 0;
        try {
            return await this.deleteMatching(this.key(pattern));
        }
        catch (error) {
            if (isReplyError(error)) {
                logger.warn(`Cache: CLEAR failed (${error.message})`);
            }
            else {
                this.enterOutage("CLEAR", error);
            }
            return 0;
        }
    }
    async expire(key, seconds) {
        return this.exec("EXPIRE", false, async (cache) => (await cache.expire(this.key(key), seconds)) === 1);
    }
    /** @returns {Promise<number>} - Seconds left, -1 without expiry, -2 when missing (or Redis unreachable) */
    async ttl(key) {
        return this.exec("TTL", -2, (cache) => cache.ttl(this.key(key)));
    }
    /**
     * Closes the connection: QUIT, then a forced disconnect when Redis doesn't answer in time (a stalled Redis
     * never answers QUIT), so app.close() / shutdown() always end
     */
    async disconnect() {
        var _a;
        this.stopProbe();
        if (!this.cache)
            return;
        const client = this.cache;
        const limit = Number.isFinite(this.options.commandTimeout) ? Math.max(this.options.commandTimeout, 200) : 1000;
        try {
            await withTimeout(client.quit(), limit);
            logger.info("Redis connection closed");
        }
        catch (error) {
            (_a = client.disconnect) === null || _a === void 0 ? void 0 : _a.call(client);
            logger.warn(`Redis disconnect: ${error.message}, connection closed`);
        }
    }
    checkTTL(ttl) {
        if (ttl === -1)
            return -1;
        if (!Number.isSafeInteger(ttl) || ttl <= 0) {
            throw new Error(`Invalid TTL ${JSON.stringify(ttl)} (seconds as a positive integer, or -1 / "forever")`);
        }
        return ttl;
    }
    /**
     * Converts a TTL string to seconds: "<n> <unit>" with second, minute, hour, day, week, month (30 days), year
     * (365 days), singular or plural; "forever" gives -1 (no expiry)
     * @param {string} str - TTL string
     * @returns {number} - Seconds, or -1 for "forever"
     * @throws {Error} - On an invalid string (e.g. "2h")
     */
    strToTTL(str) {
        if (str === "forever")
            return -1;
        const match = typeof str === "string" ? str.trim().match(/^(\d+)\s+([a-z]+?)s?$/) : null;
        const seconds = match && TTL_UNITS[match[2]] ? Number(match[1]) * TTL_UNITS[match[2]] : NaN;
        if (!Number.isSafeInteger(seconds) || seconds <= 0) {
            throw new Error(`Invalid TTL ${JSON.stringify(str)} (e.g. "30 seconds", "6 months", "forever")`);
        }
        return seconds;
    }
}
CacheAccessor.enabled = false;
CacheAccessor.pendingOptions = {};
/** Key prefixes clear() must never touch (rate limit counters) */
CacheAccessor.reservedPrefixes = new Set(["lyra:ratelimit:"]);
export const cacheAccessor = new CacheAccessor();
//# sourceMappingURL=CacheAccessor.js.map