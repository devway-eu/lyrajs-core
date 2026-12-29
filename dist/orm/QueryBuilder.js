import { db } from "../orm/Database.js";
import { hydrateEntity } from "../orm/Hydrator.js";
import { decodeJsonColumns } from "../orm/jsonColumns.js";
/**
 * QueryBuilder class
 * Fluent query builder for constructing SQL queries programmatically
 * Provides chainable methods for SELECT, INSERT, UPDATE, DELETE with automatic SQL injection prevention
 * Supports WHERE clauses, JOINs, ORDER BY, LIMIT, and raw SQL
 * @example
 * const qb = new QueryBuilder(User)
 * const users = await qb
 *   .selectFrom('users', ['id', 'name'])
 *   .where('active', '=', true)
 *   .orderBy('name', 'ASC')
 *   .limit(10)
 *   .execute()
 */
export class QueryBuilder {
    /**
     * Creates a new QueryBuilder instance
     * @param {Entity<EntityInterface> | StdConstructor | null} entity - Optional entity class for result mapping
     */
    constructor(entity = null) {
        // private readonly table: string
        this.entity = null;
        this.sql = ``;
        this.params = [];
        this.selectFrom = (table, columns = ["*"]) => {
            const safeTable = this.sanitizeIdentifier(table);
            const safeColumns = columns.map((col) => (col === "*" ? "*" : this.sanitizeIdentifier(col)));
            this.sql += `SELECT ${safeColumns.join(", ")} FROM ${safeTable} `;
            return this;
        };
        this.insertInto = (table) => {
            const safeTable = this.sanitizeIdentifier(table);
            this.sql += `INSERT INTO ${safeTable} `;
            return this;
        };
        this.insertData = (data) => {
            const safeColumns = Object.keys(data).map((col) => this.sanitizeIdentifier(col));
            this.sql += `(${safeColumns.join(", ")}) VALUES (${Object.values(data)
                .map(() => "?")
                .join(", ")}) `;
            this.params = Object.values(data);
            return this;
        };
        this.updateFrom = (table) => {
            const safeTable = this.sanitizeIdentifier(table);
            this.sql += `UPDATE ${safeTable} `;
            return this;
        };
        this.updateData = (data) => {
            const safeUpdates = Object.entries(data).map(([key]) => `${this.sanitizeIdentifier(key)} = ?`);
            this.sql += `SET ${safeUpdates.join(", ")} `;
            this.params = Object.values(data);
            return this;
        };
        this.deleteFrom = (table) => {
            const safeTable = this.sanitizeIdentifier(table);
            this.sql += `DELETE FROM ${safeTable} `;
            return this;
        };
        this.join = (table, on, type = "LEFT") => {
            const safeTable = this.sanitizeIdentifier(table);
            // Sanitize the ON clause by validating it contains only valid identifiers and operators
            const sanitizedOn = this.sanitizeJoinCondition(on);
            this.sql += ` ${type} JOIN ${safeTable} ON ${sanitizedOn} `;
            return this;
        };
        this.where = (column, test, value) => {
            this.sql += `WHERE ${this.buildCondition(column, test, value)} `;
            return this;
        };
        this.andWhere = (column, test, value) => {
            this.sql += `AND ${this.buildCondition(column, test, value)} `;
            return this;
        };
        this.orWhere = (column, test, value) => {
            this.sql += `OR ${this.buildCondition(column, test, value)} `;
            return this;
        };
        this.orderBy = (column, direction = "ASC") => {
            const safeColumn = this.sanitizeIdentifier(column);
            this.sql += `ORDER BY ${safeColumn} ${direction} `;
            return this;
        };
        this.limit = (limit, offset = 0) => {
            this.sql += `LIMIT ${offset}, ${limit} `;
            return this;
        };
        this.raw = (sql, params) => {
            this.sql = sql;
            this.params = params;
            return this;
        };
        this.getSqlQuery = () => {
            return {
                sql: this.sql,
                params: this.params
            };
        };
        /**
         * Runs the query and answers mysql2's `[rows, fields]` pair (unchanged, for `const [rows] = await ...execute()`)
         * With an entity class given to the constructor, the rows inside the pair are mapped to instances; without one,
         * their JSON columns are decoded the same way on MySQL and MariaDB (see decodeJsonColumns).
         * To get the rows themselves, use fetch() / fetchOne().
         * The rows are typed `unknown` unless given: `execute<BookRow[]>()`, or use `fetch<T>()`
         * @template R - Type of the first element (rows, or the write result for INSERT / UPDATE / DELETE)
         * @returns {Promise<[R, FieldPacket[]]>} - mysql2 result pair
         */
        this.execute = async () => {
            const data = await db.query(this.sql, this.params);
            if (Array.isArray(data) && Array.isArray(data[0]) && typeof this.entity === "function") {
                return [this.mapRows(data[0], data[1]), data[1]];
            }
            if (Array.isArray(data))
                await decodeJsonColumns(data[0], data[1]);
            return data;
        };
        /**
         * Runs the query and answers its rows (mapped to the entity class given to the constructor, if any; otherwise
         * with their JSON columns decoded, see decodeJsonColumns)
         * Works after the builder methods and after raw(). Answers [] for a query that returns no rows (a write).
         * @template R - Row type
         * @returns {Promise<R[]>} - The rows
         * @example
         * const books = await new QueryBuilder().raw("SELECT * FROM book WHERE id IN (?)", [ids]).fetch<BookRow>()
         * const users = await new QueryBuilder(User).selectFrom("user").where("role", "=", "ROLE_ADMIN").fetch<User>()
         */
        this.fetch = async () => {
            const [rows, fields] = (await db.query(this.sql, this.params));
            if (!Array.isArray(rows))
                return [];
            if (typeof this.entity === "function")
                return this.mapRows(rows, fields);
            return (await decodeJsonColumns(rows, fields));
        };
        /**
         * Runs the query and answers its first row, or null (mapped to the entity class, if any)
         * @template R - Row type
         * @returns {Promise<R | null>} - First row or null
         * @example
         * const book = await new QueryBuilder().selectFrom("book").where("isbn", "=", isbn).fetchOne<BookRow>()
         */
        this.fetchOne = async () => {
            const rows = await this.fetch();
            return rows.length > 0 ? rows[0] : null;
        };
        this.entity = entity;
        return this;
    }
    /**
     * Sanitizes SQL identifiers (table names, column names) to prevent SQL injection
     * @param identifier - The identifier to sanitize
     * @returns The sanitized identifier wrapped in backticks
     * @throws Error if identifier contains invalid characters
     */
    sanitizeIdentifier(identifier) {
        // Allow table.column syntax
        if (identifier.includes(".")) {
            const parts = identifier.split(".");
            return parts.map((part) => this.sanitizeIdentifier(part)).join(".");
        }
        // Only allow valid SQL identifiers: letters, numbers, underscores
        // Must start with letter or underscore
        if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(identifier)) {
            throw new Error(`Invalid SQL identifier: ${identifier}`);
        }
        return `\`${identifier}\``;
    }
    /**
     * Sanitizes JOIN ON conditions to prevent SQL injection
     * Supports simple conditions like "users.id = posts.user_id"
     */
    sanitizeJoinCondition(condition) {
        // Match pattern: identifier operator identifier
        // e.g., "users.id = posts.user_id" or "a.id = b.id"
        const pattern = /^([a-zA-Z_][a-zA-Z0-9_.]*)\s*(=|!=|<|>|<=|>=)\s*([a-zA-Z_][a-zA-Z0-9_.]*)$/;
        const match = condition.trim().match(pattern);
        if (!match) {
            throw new Error(`Invalid JOIN condition: ${condition}`);
        }
        const [, left, operator, right] = match;
        const safeLeft = this.sanitizeIdentifier(left);
        const safeRight = this.sanitizeIdentifier(right);
        return `${safeLeft} ${operator} ${safeRight}`;
    }
    /**
     * Builds one condition for where / andWhere / orWhere
     * - IN / NOT IN: `col IN (?)` with the list as one parameter (an empty list: `1 = 0` / `1 = 1`)
     * - IS NULL / IS NOT NULL: no parameter
     * - otherwise: `col <test> ?`
     * @private
     */
    buildCondition(column, test, value) {
        const safeColumn = this.sanitizeIdentifier(column);
        if (test === "IS NULL" || test === "IS NOT NULL") {
            return `${safeColumn} ${test}`;
        }
        if (test === "IN" || test === "NOT IN") {
            const list = Array.isArray(value) ? value : [value];
            if (list.length === 0)
                return test === "IN" ? "1 = 0" : "1 = 1";
            this.params.push(list);
            return `${safeColumn} ${test} (?)`;
        }
        this.params.push(value);
        return `${safeColumn} ${test} ?`;
    }
    /**
     * Maps raw rows to instances of the entity class (default property values, then the row's values; JSON columns
     * answered as strings are parsed, see hydrateEntity)
     * @private
     */
    mapRows(rows, fields) {
        const EntityClass = this.entity;
        return rows.map((row) => hydrateEntity(EntityClass, row, fields));
    }
}
//# sourceMappingURL=QueryBuilder.js.map