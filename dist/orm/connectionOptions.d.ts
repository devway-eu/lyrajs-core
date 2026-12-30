import { type Pool, type PoolOptions } from "mysql2/promise";
import type { DbConfig } from "../types/index.js";
/** How the app reaches the database, from database.yaml: passed to mysql2 as is */
export interface DatabaseConnectionOptions {
    /** Unix socket (or Windows named pipe) of a server on the same machine; host and port are then unused */
    socketPath?: string;
    /** TLS: `ca` is the PEM read from `database.ssl.ca`; certificates are checked unless `reject_unauthorized: false` */
    ssl?: {
        ca?: string;
        rejectUnauthorized: boolean;
    };
    /** Fetch MySQL 8's RSA public key over a plain connection (mysql2 refuses by default since 3.26) */
    allowPublicKeyRetrieval?: boolean;
}
type ConnectionConfig = Pick<DbConfig, "socket_path" | "ssl" | "allow_public_key_retrieval">;
/**
 * mysql2 options for socket_path, ssl and allow_public_key_retrieval in database.yaml. Only the keys that are set
 * are returned, so mysql2's defaults (TCP, no TLS, no public key retrieval) stay otherwise.
 * @param {ConnectionConfig} config - The `database` section of database.yaml
 * @returns {DatabaseConnectionOptions}
 * @throws {Error} - A value of the wrong type, an unknown ssl key or an unreadable CA file: wrong settings stop the
 *   app at startup rather than connecting in a way nobody chose
 */
export declare function resolveConnectionOptions(config: ConnectionConfig): DatabaseConnectionOptions;
/**
 * Adds to mysql2's PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED error the database.yaml settings that solve it (mysql2's own
 * message names its options, not LyraJS's keys). Other errors are returned unchanged.
 * @param {unknown} error - A connection or query error
 * @returns {unknown} - The same error
 */
export declare function addConnectionHint(error: unknown): unknown;
/**
 * A mysql2 pool with database.yaml's socket_path, ssl and allow_public_key_retrieval, whose connection errors name
 * those settings when MySQL 8 refuses a plain connection. Used by `db` and by Maestro's commands.
 * @param {PoolOptions} options - host, port, user, database, pool settings...
 * @param {ConnectionConfig} [config] - database.yaml's `database` section (read from the project by default)
 * @returns {Pool}
 */
export declare function createDatabasePool(options: PoolOptions, config?: ConnectionConfig): Pool;
export {};
