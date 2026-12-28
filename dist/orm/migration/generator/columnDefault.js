/**
 * Column defaults in migrations (F16): written from the column type, checked when the migration is generated, and
 * compared with the database's (MySQL and MariaDB report them differently) without phantom changes.
 */
const NUMBER_TYPES = new Set(["tinyint", "smallint", "mediumint", "int", "integer", "bigint", "float", "double", "decimal", "relation"]);
const BOOL_TYPES = new Set(["bool", "boolean"]);
/** Literal defaults are refused on these types: only expression defaults, DEFAULT ('...') */
const EXPRESSION_TYPES = new Set(["tinytext", "text", "mediumtext", "longtext", "json", "tinyblob", "blob", "mediumblob", "longblob"]);
const DATETIME_TYPES = new Set(["timestamp", "datetime"]);
const CURRENT_TIMESTAMP = /^current_timestamp(?:\((\d?)\))?$/i;
const NUMBER_PATTERN = /^-?\d+(\.\d+)?([eE][-+]?\d+)?$/;
const fail = (context, column, reason) => new Error(`Column ${context.table}.${column.name}: ${reason}`);
/** SQL string literal: quotes doubled, backslashes escaped (default sql_mode) */
export const sqlString = (value) => `'${value.replace(/\\/g, "\\\\").replace(/'/g, "''")}'`;
/**
 * Tells whether a server accepts expression defaults (`DEFAULT ('...')`, needed on TEXT / BLOB / JSON columns):
 * MySQL >= 8.0.13, MariaDB >= 10.2. An unknown version is not refused.
 * @param {string} version - `SELECT VERSION()` (e.g. "8.0.30", "10.5.21-MariaDB-...")
 */
export function supportsExpressionDefaults(version) {
    if (!version)
        return true;
    const match = String(version).match(/^(\d+)\.(\d+)\.(\d+)/);
    if (!match)
        return true;
    const [major, minor, patch] = match.slice(1).map(Number);
    if (/mariadb/i.test(version))
        return major > 10 || (major === 10 && minor >= 2);
    if (major !== 8)
        return major > 8;
    return minor > 0 || patch >= 13;
}
const toBoolean = (value) => {
    if (value === true || value === 1 || value === "1" || value === "true")
        return "1";
    if (value === false || value === 0 || value === "0" || value === "false")
        return "0";
    return null;
};
/**
 * The SQL written after DEFAULT for a column, or null when it has no default
 * - bool: 1 / 0; numbers: unquoted; strings, dates, enums: quoted and escaped
 * - timestamp / datetime: CURRENT_TIMESTAMP(n) unquoted
 * - text / blob / json: expression form `('...')` (JSON values encoded), MySQL >= 8.0.13 / MariaDB >= 10.2
 * - null: NULL on a nullable column
 * @throws {Error} - On a default that doesn't fit the column (naming the table and column)
 */
export function formatColumnDefault(column, context) {
    const value = column.default;
    if (value === undefined)
        return null;
    const type = String(column.type).toLowerCase();
    if (value === null) {
        if (column.nullable === false)
            throw fail(context, column, "default null on a NOT NULL column");
        return "NULL";
    }
    if (BOOL_TYPES.has(type)) {
        const bool = toBoolean(value);
        if (bool === null)
            throw fail(context, column, `default ${JSON.stringify(value)} is not a bool (true / false, 1 / 0)`);
        return bool;
    }
    if (NUMBER_TYPES.has(type)) {
        const text = typeof value === "number" ? String(value) : typeof value === "string" ? value.trim() : "";
        if (!NUMBER_PATTERN.test(text) || !Number.isFinite(Number(text))) {
            throw fail(context, column, `default ${JSON.stringify(value)} is not a number (type ${type})`);
        }
        return text;
    }
    if (EXPRESSION_TYPES.has(type)) {
        if (!supportsExpressionDefaults(context.serverVersion)) {
            throw fail(context, column, `a default on a ${type.toUpperCase()} column needs MySQL 8.0.13 or MariaDB 10.2 (this server: ${context.serverVersion}). ` +
                "Remove the default, or set the value in code.");
        }
        const text = type === "json" ? JSON.stringify(value) : typeof value === "string" ? value : JSON.stringify(value);
        return `(${sqlString(text)})`;
    }
    if (DATETIME_TYPES.has(type) && typeof value === "string") {
        const now = value.trim().match(CURRENT_TIMESTAMP);
        if (now)
            return now[1] ? `CURRENT_TIMESTAMP(${now[1]})` : "CURRENT_TIMESTAMP";
    }
    if (value instanceof Date) {
        if (Number.isNaN(value.getTime()))
            throw fail(context, column, "default is an invalid date");
        const iso = value.toISOString();
        return sqlString(type === "date" ? iso.slice(0, 10) : iso.slice(0, 19).replace("T", " "));
    }
    if (typeof value === "object") {
        throw fail(context, column, `default ${JSON.stringify(value)} is an object (only JSON / TEXT columns take one)`);
    }
    const text = String(value);
    if (type === "enum" && Array.isArray(column.enumValues) && column.enumValues.length > 0 && !column.enumValues.includes(text)) {
        throw fail(context, column, `default ${JSON.stringify(text)} is not one of ${column.enumValues.join(", ")}`);
    }
    return sqlString(text);
}
/**
 * A default as a comparable string, from the entity or from the database (information_schema.COLUMNS.COLUMN_DEFAULT):
 * MySQL reports `1`, `draft`, `CURRENT_TIMESTAMP`, `_utf8mb4\'{...}\'` (expressions); MariaDB `'draft'` (quoted),
 * `NULL` for no default, `current_timestamp()`. null means "no default".
 */
export function canonicalDefault(value, type) {
    var _a, _b;
    if (value === undefined || value === null)
        return null;
    const kind = String(type).toLowerCase();
    if (typeof value !== "string") {
        if (BOOL_TYPES.has(kind) || (kind === "tinyint" && typeof value === "boolean"))
            return (_a = toBoolean(value)) !== null && _a !== void 0 ? _a : String(value);
        if (value instanceof Date)
            return value.toISOString().slice(0, 19).replace("T", " ");
        if (typeof value === "object")
            return JSON.stringify(value);
        return typeof value === "boolean" ? (value ? "1" : "0") : String(value);
    }
    let text = value.trim();
    if (text === "NULL")
        return null; // MariaDB: no default (a string default 'NULL' is reported quoted)
    // MySQL expression default: _utf8mb4\'...\'  →  ...
    const expression = text.match(/^(?:_[a-z0-9]+)?\\'([\s\S]*)\\'$/i);
    if (expression)
        text = expression[1].replace(/\\'/g, "'");
    else {
        const quoted = text.match(/^'([\s\S]*)'$/); // MariaDB: quoted literal
        if (quoted)
            text = quoted[1].replace(/''/g, "'").replace(/\\\\/g, "\\");
    }
    const now = text.match(CURRENT_TIMESTAMP);
    if (now)
        return now[1] ? `CURRENT_TIMESTAMP(${now[1]})` : "CURRENT_TIMESTAMP";
    if (BOOL_TYPES.has(kind))
        return (_b = toBoolean(text)) !== null && _b !== void 0 ? _b : text;
    if (NUMBER_TYPES.has(kind) && NUMBER_PATTERN.test(text))
        return String(Number(text));
    // JSON: compare decoded values (spacing differs between servers)
    if (kind === "json" || text.startsWith("{") || text.startsWith("[")) {
        try {
            return JSON.stringify(JSON.parse(text));
        }
        catch (_c) {
            return text;
        }
    }
    return text;
}
//# sourceMappingURL=columnDefault.js.map