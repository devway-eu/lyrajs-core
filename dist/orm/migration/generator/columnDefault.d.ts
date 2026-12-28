/**
 * Column defaults in migrations (F16): written from the column type, checked when the migration is generated, and
 * compared with the database's (MySQL and MariaDB report them differently) without phantom changes.
 */
type DefaultColumn = {
    name: string;
    type: string;
    nullable?: boolean;
    default?: unknown;
    enumValues?: string[];
};
type Context = {
    /** Table name, for error messages */
    table: string;
    /** Server version (SELECT VERSION()); unknown: nothing is refused for the version */
    serverVersion?: string;
};
/** SQL string literal: quotes doubled, backslashes escaped (default sql_mode) */
export declare const sqlString: (value: string) => string;
/**
 * Tells whether a server accepts expression defaults (`DEFAULT ('...')`, needed on TEXT / BLOB / JSON columns):
 * MySQL >= 8.0.13, MariaDB >= 10.2. An unknown version is not refused.
 * @param {string} version - `SELECT VERSION()` (e.g. "8.0.30", "10.5.21-MariaDB-...")
 */
export declare function supportsExpressionDefaults(version: string | undefined | null): boolean;
/**
 * The SQL written after DEFAULT for a column, or null when it has no default
 * - bool: 1 / 0; numbers: unquoted; strings, dates, enums: quoted and escaped
 * - timestamp / datetime: CURRENT_TIMESTAMP(n) unquoted
 * - text / blob / json: expression form `('...')` (JSON values encoded), MySQL >= 8.0.13 / MariaDB >= 10.2
 * - null: NULL on a nullable column
 * @throws {Error} - On a default that doesn't fit the column (naming the table and column)
 */
export declare function formatColumnDefault(column: DefaultColumn, context: Context): string | null;
/**
 * A default as a comparable string, from the entity or from the database (information_schema.COLUMNS.COLUMN_DEFAULT):
 * MySQL reports `1`, `draft`, `CURRENT_TIMESTAMP`, `_utf8mb4\'{...}\'` (expressions); MariaDB `'draft'` (quoted),
 * `NULL` for no default, `current_timestamp()`. null means "no default".
 */
export declare function canonicalDefault(value: unknown, type: string): string | null;
export {};
