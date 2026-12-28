import type { RedisOptions } from "ioredis"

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
  path?: string
  host?: string
  port?: string | number
  user?: string
  username?: string
  password?: string
  db?: string | number
  tls?: boolean | string | Record<string, unknown>
  cache_prefix?: string
  on_reconnect?: string
  replay_queue_size?: string | number
  command_timeout?: string | number
}

const isEmpty = (value: unknown) => value === undefined || value === null || value === ""

const toInteger = (value: string | number, name: string, min: number): number => {
  const parsed = typeof value === "number" ? value : /^\d+$/.test(String(value).trim()) ? Number(value) : NaN
  if (!Number.isSafeInteger(parsed) || parsed < min) {
    throw new Error(`redis.yaml: invalid ${name} ${JSON.stringify(value)}`)
  }
  return parsed
}

/**
 * Builds ioredis connection options from redis.yaml values
 * Empty values (an unset %env(...)%) are left out, so ioredis defaults apply
 * @param {RedisYamlConfig} config - The `redis:` section of redis.yaml
 * @returns {RedisOptions} - Options for `new Redis(options)`
 * @throws {Error} - On an invalid port or db
 * @example
 * buildRedisOptions({ path: "/run/redis/redis.sock", password: "secret" }) // { path, password }
 */
export function buildRedisOptions(config: RedisYamlConfig = {}): RedisOptions {
  const options: RedisOptions = {}

  if (!isEmpty(config.path)) {
    options.path = String(config.path)
  } else {
    if (!isEmpty(config.host)) options.host = String(config.host)
    if (!isEmpty(config.port)) options.port = toInteger(config.port as string | number, "port", 1)
  }

  const username = !isEmpty(config.username) ? config.username : config.user
  if (!isEmpty(username)) options.username = String(username)
  if (!isEmpty(config.password)) options.password = String(config.password)
  if (!isEmpty(config.db)) options.db = toInteger(config.db as string | number, "db", 0)

  const tls = config.tls
  if (tls === true || tls === "true") {
    options.tls = {}
  } else if (typeof tls === "object" && tls !== null) {
    options.tls = tls as RedisOptions["tls"]
  }

  return options
}
