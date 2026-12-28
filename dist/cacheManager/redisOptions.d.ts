import type { RedisOptions } from "ioredis";
/**
 * Connection settings read from config/redis.yaml (all optional)
 * - `path`: Unix socket (replaces host / port)
 * - `host`, `port`
 * - `username` (or `user`), `password`: Redis 6+ ACL user, or password only
 * - `db`: database index
 * - `tls`: true (default TLS options) or an object of TLS options; false or empty to disable
 * Cache manager settings in the same file: `cache_prefix`, `on_reconnect`, `replay_queue_size` (see CacheManagerOptions)
 */
export type RedisYamlConfig = {
    path?: string;
    host?: string;
    port?: string | number;
    user?: string;
    username?: string;
    password?: string;
    db?: string | number;
    tls?: boolean | string | Record<string, unknown>;
    cache_prefix?: string;
    on_reconnect?: string;
    replay_queue_size?: string | number;
    command_timeout?: string | number;
};
/**
 * Builds ioredis connection options from redis.yaml values
 * Empty values (an unset %env(...)%) are left out, so ioredis defaults apply
 * @param {RedisYamlConfig} config - The `redis:` section of redis.yaml
 * @returns {RedisOptions} - Options for `new Redis(options)`
 * @throws {Error} - On an invalid port or db
 * @example
 * buildRedisOptions({ path: "/run/redis/redis.sock", password: "secret" }) // { path, password }
 */
export declare function buildRedisOptions(config?: RedisYamlConfig): RedisOptions;
