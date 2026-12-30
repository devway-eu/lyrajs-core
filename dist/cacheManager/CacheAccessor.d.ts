import { Redis } from "ioredis";
/**
 * What the cache does when Redis comes back after an outage
 * - "replay" (default): deletes / invalidations that failed during the outage are sent again; if more of them failed
 *   than `replayQueueSize`, the whole cache prefix is cleared instead
 * - "clear": the whole cache prefix is cleared
 * - "none": nothing (stale entries are served until their TTL)
 * Without replay or clear, an entry invalidated during an outage is served stale until its TTL: a problem for any
 * app whose answers depend on the viewer (permissions, visibility).
 */
export type CacheReconnectMode = "replay" | "clear" | "none";
/**
 * Cache manager options (redis.yaml: cache_prefix, on_reconnect, replay_queue_size; or app.useCacheManager(options))
 */
export interface CacheManagerOptions {
    /** Prefix of every cache key (default "lyra:cache:"); clear() never goes outside it. Can't be empty. */
    prefix?: string;
    /** See CacheReconnectMode (default "replay") */
    onReconnect?: CacheReconnectMode;
    /** Failed deletes kept for replay (default 1000 keys) */
    replayQueueSize?: number;
    /**
     * Time limit of each cache operation, in ms (default 200; redis.yaml command_timeout). Past it, the operation
     * answers a miss / its fallback and the cache enters an outage. 0 or null: no limit.
     */
    commandTimeout?: number | string | null;
    /** During an outage, one probe command about every probeInterval ms (default 1000); the first success ends it */
    probeInterval?: number | string;
}
/** The ioredis commands the cache manager and the rate limit store use */
export type CacheClient = Pick<Redis, "get" | "mget" | "set" | "setex" | "del" | "exists" | "incrby" | "decrby" | "expire" | "ttl" | "scan" | "eval" | "quit" | "on" | "once"> & {
    status?: string;
    disconnect?: () => void;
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
export declare class CacheAccessor {
    private cache;
    private static enabled;
    private static pendingOptions;
    /** Key prefixes clear() must never touch (rate limit counters) */
    private static reservedPrefixes;
    private initialized;
    private options;
    private outage;
    /** An end of outage (replay / clear) is running: a second one (the probe and "ready" together) waits for it */
    private ending;
    private pendingDeletes;
    private replayOverflowed;
    private probeTimer;
    constructor();
    /**
     * Enables the cache manager (called by app.useCacheManager())
     * @param {CacheManagerOptions} options - Overrides the cache settings of redis.yaml
     */
    static enable(options?: CacheManagerOptions): void;
    /** Disables the cache manager: operations become no-ops */
    static disable(): void;
    static isEnabled(): boolean;
    /**
     * Declares a key prefix that clear() must never delete (used by RedisRateLimitStore for its counters)
     * @param {string} prefix - Key prefix
     */
    static reservePrefix(prefix: string): void;
    /**
     * Uses a given Redis client (ioredis or compatible) instead of the one built from redis.yaml
     * @param {CacheClient} client - Connected client
     * @param {CacheManagerOptions} options - Cache settings (defaults for anything left out)
     */
    useClient(client: CacheClient, options?: CacheManagerOptions): void;
    /**
     * The Redis client the cache uses (null when the cache manager is not enabled)
     * Shared with RedisRateLimitStore by default.
     */
    getClient(): CacheClient | null;
    initialize(): Promise<{
        success: boolean;
        error?: string;
    }>;
    private initializeRedis;
    private attachClient;
    private getCache;
    private key;
    /**
     * Starts an outage (one warning), unless already in one: operations answer at once, deletes are queued, a probe is
     * sent about every probeInterval
     */
    private enterOutage;
    /** The next probe, probeInterval after the previous one ended (never two at once) */
    private startProbe;
    private stopProbe;
    /** One command; skipped while the client reconnects (its "ready" ends the outage then) */
    private probe;
    /**
     * Redis answers again (the probe, or the client's "ready"): replay or clear as configured, then end the outage
     * The outage stays on until the replay (or the clear) is done: reads answer a miss and new deletes are queued, so a
     * read never gets a value one of the missed deletes is about to remove (F29). Deletes queued during the replay are
     * replayed in turn. A replay that fails keeps the outage on and its keys, and the probe tries again.
     */
    private endOutage;
    /**
     * Runs one cache operation: at once with its fallback during an outage or while the client isn't ready, else with
     * the time limit. A timeout or a failure starts an outage; onFailure runs in both cases (e.g. queue a delete). A
     * Redis error reply only logs a warning.
     */
    private exec;
    private queueDelete;
    /** SCAN + DEL of the keys matching a full pattern, never the reserved prefixes; answers the count deleted */
    private deleteMatching;
    get<T = any>(key: string | string[]): Promise<T | T[] | null>;
    /**
     * Stores a value (JSON-encoded)
     * @param {string} key - Key (under the cache prefix)
     * @param {T} value - Value
     * @param {number | string} ttl - Seconds (positive integer), a string ("10 minutes", "6 months"), "forever" or -1
     *   for no expiry; left out: no expiry. An invalid TTL logs a warning and nothing is stored.
     */
    set<T = any>(key: string, value: T, ttl?: number | string): Promise<void>;
    /**
     * Deletes keys. While Redis is unreachable, the keys are kept and deleted when it returns (onReconnect "replay").
     * @returns {Promise<number>} - Number of keys deleted (0 while Redis is unreachable)
     */
    delete(...keys: string[]): Promise<number>;
    exists(key: string): Promise<boolean>;
    /** @returns {Promise<number>} - The new value (0 while Redis is unreachable) */
    increment(key: string, amount?: number): Promise<number>;
    /** @returns {Promise<number>} - The new value (0 while Redis is unreachable) */
    decrement(key: string, amount?: number): Promise<number>;
    /**
     * Deletes the cache keys matching a pattern, under the cache prefix only (SCAN, never KEYS)
     * Never touches reserved prefixes (rate limit counters), even with a cache prefix that contains them.
     * The time limit applies to each SCAN / DEL page, not to the whole clear.
     * @param {string} pattern - Glob pattern relative to the cache prefix ("book:*", or "*" for the whole cache); required
     * @returns {Promise<number>} - Number of keys deleted
     */
    clear(pattern?: string): Promise<number>;
    expire(key: string, seconds: number): Promise<boolean>;
    /** @returns {Promise<number>} - Seconds left, -1 without expiry, -2 when missing (or Redis unreachable) */
    ttl(key: string): Promise<number>;
    /**
     * Closes the connection: QUIT, then a forced disconnect when Redis doesn't answer in time (a stalled Redis
     * never answers QUIT), so app.close() / shutdown() always end
     */
    disconnect(): Promise<void>;
    private checkTTL;
    /**
     * Converts a TTL string to seconds: "<n> <unit>" with second, minute, hour, day, week, month (30 days), year
     * (365 days), singular or plural; "forever" gives -1 (no expiry)
     * @param {string} str - TTL string
     * @returns {number} - Seconds, or -1 for "forever"
     * @throws {Error} - On an invalid string (e.g. "2h")
     */
    strToTTL(str: string): number;
}
export declare const cacheAccessor: CacheAccessor;
