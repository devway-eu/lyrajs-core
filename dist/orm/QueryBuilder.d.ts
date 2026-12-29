import type { FieldPacket } from "mysql2";
import { Entity } from "../orm/Entity.js";
import { EntityInterface, StdArray, StdConstructor, StdObject } from "../types/index.js";
/**
 * Comparison accepted by QueryBuilder.where / andWhere / orWhere
 * IN / NOT IN take a list; IS NULL / IS NOT NULL ignore the value
 */
export type WhereOperator = "=" | ">" | "<" | ">=" | "<=" | "!=" | "IS" | "LIKE" | "IN" | "NOT IN" | "IS NULL" | "IS NOT NULL" | "NOT LIKE";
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
export declare class QueryBuilder {
    private readonly entity?;
    private sql;
    private params;
    /**
     * Creates a new QueryBuilder instance
     * @param {Entity<EntityInterface> | StdConstructor | null} entity - Optional entity class for result mapping
     */
    constructor(entity?: Entity<EntityInterface> | StdConstructor | null);
    /**
     * Sanitizes SQL identifiers (table names, column names) to prevent SQL injection
     * @param identifier - The identifier to sanitize
     * @returns The sanitized identifier wrapped in backticks
     * @throws Error if identifier contains invalid characters
     */
    private sanitizeIdentifier;
    selectFrom: (table: string, columns?: string[]) => this;
    insertInto: (table: string) => this;
    insertData: (data: StdObject) => this;
    updateFrom: (table: string) => this;
    updateData: (data: StdObject) => this;
    deleteFrom: (table: string) => this;
    join: (table: string, on: string, type?: "INNER" | "LEFT" | "RIGHT" | "FULL") => this;
    /**
     * Sanitizes JOIN ON conditions to prevent SQL injection
     * Supports simple conditions like "users.id = posts.user_id"
     */
    private sanitizeJoinCondition;
    /**
     * Builds one condition for where / andWhere / orWhere
     * - IN / NOT IN: `col IN (?)` with the list as one parameter (an empty list: `1 = 0` / `1 = 1`)
     * - IS NULL / IS NOT NULL: no parameter
     * - otherwise: `col <test> ?`
     * @private
     */
    private buildCondition;
    where: (column: string, test: WhereOperator, value: string | number | boolean | null | readonly (string | number | boolean | null)[]) => this;
    andWhere: (column: string, test: WhereOperator, value: string | number | boolean | null | readonly (string | number | boolean | null)[]) => this;
    orWhere: (column: string, test: WhereOperator, value: string | number | boolean | null | readonly (string | number | boolean | null)[]) => this;
    orderBy: (column: string, direction?: "ASC" | "DESC") => this;
    limit: (limit: number, offset?: number) => this;
    raw: (sql: string, params: StdArray) => this;
    getSqlQuery: () => {
        sql: string;
        params: StdArray;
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
    execute: <R = unknown>() => Promise<[R, FieldPacket[]]>;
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
    fetch: <R = StdObject>() => Promise<R[]>;
    /**
     * Runs the query and answers its first row, or null (mapped to the entity class, if any)
     * @template R - Row type
     * @returns {Promise<R | null>} - First row or null
     * @example
     * const book = await new QueryBuilder().selectFrom("book").where("isbn", "=", isbn).fetchOne<BookRow>()
     */
    fetchOne: <R = StdObject>() => Promise<R | null>;
    /**
     * Maps raw rows to instances of the entity class (default property values, then the row's values; JSON columns
     * answered as strings are parsed, see hydrateEntity)
     * @private
     */
    private mapRows;
}
