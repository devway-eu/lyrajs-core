import fs from "node:fs"
import path from "node:path"

import mysql, { type Pool, type PoolOptions } from "mysql2/promise"

import { DatabaseConfig } from "@/core/config"
import type { DbConfig } from "@/core/types"

/** How the app reaches the database, from database.yaml: passed to mysql2 as is */
export interface DatabaseConnectionOptions {
  /** Unix socket (or Windows named pipe) of a server on the same machine; host and port are then unused */
  socketPath?: string
  /** TLS: `ca` is the PEM read from `database.ssl.ca`; certificates are checked unless `reject_unauthorized: false` */
  ssl?: { ca?: string; rejectUnauthorized: boolean }
  /** Fetch MySQL 8's RSA public key over a plain connection (mysql2 refuses by default since 3.26) */
  allowPublicKeyRetrieval?: boolean
}

type ConnectionConfig = Pick<DbConfig, "socket_path" | "ssl" | "allow_public_key_retrieval">

/** An unset env variable reads as "": the same as a missing key */
const isEmpty = (value: unknown) =>
  value === undefined || value === null || (typeof value === "string" && value.trim() === "")

/** true / false, or "true" / "false" from the env; undefined when empty */
function readBoolean(value: unknown, key: string): boolean | undefined {
  if (isEmpty(value)) return undefined
  if (value === true || value === "true") return true
  if (value === false || value === "false") return false
  throw new Error(`database.${key} must be true or false (got ${JSON.stringify(value)})`)
}

function readSsl(value: unknown): DatabaseConnectionOptions["ssl"] {
  const flag = typeof value === "object" && value !== null ? undefined : value
  if (typeof value !== "object" || value === null) {
    if (isEmpty(flag) || flag === false || flag === "false") return undefined
    if (flag === true || flag === "true") return { rejectUnauthorized: true }
    throw new Error(`database.ssl must be true, false or { ca, reject_unauthorized } (got ${JSON.stringify(value)})`)
  }
  for (const key of Object.keys(value)) {
    if (key !== "ca" && key !== "reject_unauthorized") throw new Error(`database.ssl: unknown key "${key}"`)
  }
  const { ca, reject_unauthorized } = value as { ca?: unknown; reject_unauthorized?: unknown }
  const ssl: NonNullable<DatabaseConnectionOptions["ssl"]> = {
    rejectUnauthorized: readBoolean(reject_unauthorized, "ssl.reject_unauthorized") ?? true
  }
  if (!isEmpty(ca)) {
    if (typeof ca !== "string") throw new Error("database.ssl.ca must be the path of a PEM file")
    const file = path.resolve(process.cwd(), ca.trim())
    try {
      ssl.ca = fs.readFileSync(file, "utf8")
    } catch (error) {
      throw new Error(`database.ssl.ca: cannot read ${file} (${(error as Error).message})`)
    }
  }
  return ssl
}

/**
 * mysql2 options for socket_path, ssl and allow_public_key_retrieval in database.yaml. Only the keys that are set
 * are returned, so mysql2's defaults (TCP, no TLS, no public key retrieval) stay otherwise.
 * @param {ConnectionConfig} config - The `database` section of database.yaml
 * @returns {DatabaseConnectionOptions}
 * @throws {Error} - A value of the wrong type, an unknown ssl key or an unreadable CA file: wrong settings stop the
 *   app at startup rather than connecting in a way nobody chose
 */
export function resolveConnectionOptions(config: ConnectionConfig): DatabaseConnectionOptions {
  const options: DatabaseConnectionOptions = {}
  if (!isEmpty(config.socket_path)) {
    if (typeof config.socket_path !== "string") {
      throw new Error(`database.socket_path must be a path (got ${JSON.stringify(config.socket_path)})`)
    }
    options.socketPath = config.socket_path.trim()
  }
  const ssl = readSsl(config.ssl)
  if (ssl) options.ssl = ssl
  if (readBoolean(config.allow_public_key_retrieval, "allow_public_key_retrieval"))
    options.allowPublicKeyRetrieval = true
  return options
}

const HINT =
  "\nLyraJS: MySQL 8 (caching_sha2_password) needs its RSA public key on a connection that is neither a socket nor " +
  "TLS. In config/database.yaml set one of: socket_path (the server's Unix socket, when it runs on the same " +
  "machine), ssl (TLS), or allow_public_key_retrieval: true (accepts the risk above)."

/**
 * Adds to mysql2's PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED error the database.yaml settings that solve it (mysql2's own
 * message names its options, not LyraJS's keys). Other errors are returned unchanged.
 * @param {unknown} error - A connection or query error
 * @returns {unknown} - The same error
 */
export function addConnectionHint(error: unknown): unknown {
  if (error instanceof Error && (error as NodeJS.ErrnoException).code === "PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED") {
    if (!error.message.includes(HINT)) error.message += HINT
  }
  return error
}

/**
 * A mysql2 pool with database.yaml's socket_path, ssl and allow_public_key_retrieval, whose connection errors name
 * those settings when MySQL 8 refuses a plain connection. Used by `db` and by Maestro's commands.
 * @param {PoolOptions} options - host, port, user, database, pool settings...
 * @param {ConnectionConfig} [config] - database.yaml's `database` section (read from the project by default)
 * @returns {Pool}
 */
export function createDatabasePool(
  options: PoolOptions,
  config: ConnectionConfig = new DatabaseConfig().getConfig()
): Pool {
  const pool = mysql.createPool({ ...options, ...resolveConnectionOptions(config) })
  // query and execute borrow a connection through the same path as getConnection: the hint is added on all three
  for (const method of ["query", "execute", "getConnection"] as const) {
    const original = pool[method] as (...args: unknown[]) => Promise<unknown>
    Object.defineProperty(pool, method, {
      value: (...args: unknown[]) =>
        original.apply(pool, args).catch((error: unknown) => {
          throw addConnectionHint(error)
        }),
      writable: true,
      configurable: true
    })
  }
  return pool
}
