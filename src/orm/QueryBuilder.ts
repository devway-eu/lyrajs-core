import type { FieldPacket } from "mysql2"

import { db } from "@/core/orm/Database"
import { Entity } from "@/core/orm/Entity"
import { hydrateEntity } from "@/core/orm/Hydrator"
import { decodeJsonColumns } from "@/core/orm/jsonColumns"
import { EntityInterface, StdArray, StdConstructor, StdObject } from "@/core/types"

/**
 * Comparison accepted by QueryBuilder.where / andWhere / orWhere
 * IN / NOT IN take a list; IS NULL / IS NOT NULL ignore the value
 */
export type WhereOperator =
  | "="
  | ">"
  | "<"
  | ">="
  | "<="
  | "!="
  | "IS"
  | "LIKE"
  | "IN"
  | "NOT IN"
  | "IS NULL"
  | "IS NOT NULL"
  | "NOT LIKE"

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
  // private readonly table: string
  private readonly entity?: Entity<EntityInterface> | EntityInterface | StdObject | StdConstructor | null = null
  private sql: string = ``
  private params: StdArray = []

  /**
   * Creates a new QueryBuilder instance
   * @param {Entity<EntityInterface> | StdConstructor | null} entity - Optional entity class for result mapping
   */
  constructor(entity: Entity<EntityInterface> | StdConstructor | null = null) {
    this.entity = entity
    return this
  }

  /**
   * Sanitizes SQL identifiers (table names, column names) to prevent SQL injection
   * @param identifier - The identifier to sanitize
   * @returns The sanitized identifier wrapped in backticks
   * @throws Error if identifier contains invalid characters
   */
  private sanitizeIdentifier(identifier: string): string {
    // Allow table.column syntax
    if (identifier.includes(".")) {
      const parts = identifier.split(".")
      return parts.map((part) => this.sanitizeIdentifier(part)).join(".")
    }

    // Only allow valid SQL identifiers: letters, numbers, underscores
    // Must start with letter or underscore
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(identifier)) {
      throw new Error(`Invalid SQL identifier: ${identifier}`)
    }

    return `\`${identifier}\``
  }

  selectFrom = (table: string, columns: string[] = ["*"]) => {
    const safeTable = this.sanitizeIdentifier(table)
    const safeColumns = columns.map((col) => (col === "*" ? "*" : this.sanitizeIdentifier(col)))
    this.sql += `SELECT ${safeColumns.join(", ")} FROM ${safeTable} `
    return this
  }

  insertInto = (table: string) => {
    const safeTable = this.sanitizeIdentifier(table)
    this.sql += `INSERT INTO ${safeTable} `
    return this
  }

  insertData = (data: StdObject) => {
    const safeColumns = Object.keys(data).map((col) => this.sanitizeIdentifier(col))
    this.sql += `(${safeColumns.join(", ")}) VALUES (${Object.values(data)
      .map(() => "?")
      .join(", ")}) `
    this.params = Object.values(data)
    return this
  }

  updateFrom = (table: string) => {
    const safeTable = this.sanitizeIdentifier(table)
    this.sql += `UPDATE ${safeTable} `
    return this
  }

  updateData = (data: StdObject) => {
    const safeUpdates = Object.entries(data).map(([key]) => `${this.sanitizeIdentifier(key)} = ?`)
    this.sql += `SET ${safeUpdates.join(", ")} `
    this.params = Object.values(data)
    return this
  }

  deleteFrom = (table: string) => {
    const safeTable = this.sanitizeIdentifier(table)
    this.sql += `DELETE FROM ${safeTable} `
    return this
  }

  join = (table: string, on: string, type: "INNER" | "LEFT" | "RIGHT" | "FULL" = "LEFT") => {
    const safeTable = this.sanitizeIdentifier(table)
    // Sanitize the ON clause by validating it contains only valid identifiers and operators
    const sanitizedOn = this.sanitizeJoinCondition(on)
    this.sql += ` ${type} JOIN ${safeTable} ON ${sanitizedOn} `
    return this
  }

  /**
   * Sanitizes JOIN ON conditions to prevent SQL injection
   * Supports simple conditions like "users.id = posts.user_id"
   */
  private sanitizeJoinCondition(condition: string): string {
    // Match pattern: identifier operator identifier
    // e.g., "users.id = posts.user_id" or "a.id = b.id"
    const pattern = /^([a-zA-Z_][a-zA-Z0-9_.]*)\s*(=|!=|<|>|<=|>=)\s*([a-zA-Z_][a-zA-Z0-9_.]*)$/
    const match = condition.trim().match(pattern)

    if (!match) {
      throw new Error(`Invalid JOIN condition: ${condition}`)
    }

    const [, left, operator, right] = match
    const safeLeft = this.sanitizeIdentifier(left)
    const safeRight = this.sanitizeIdentifier(right)

    return `${safeLeft} ${operator} ${safeRight}`
  }

  /**
   * Builds one condition for where / andWhere / orWhere
   * - IN / NOT IN: `col IN (?)` with the list as one parameter (an empty list: `1 = 0` / `1 = 1`)
   * - IS NULL / IS NOT NULL: no parameter
   * - otherwise: `col <test> ?`
   * @private
   */
  private buildCondition(column: string, test: WhereOperator, value: unknown): string {
    const safeColumn = this.sanitizeIdentifier(column)

    if (test === "IS NULL" || test === "IS NOT NULL") {
      return `${safeColumn} ${test}`
    }

    if (test === "IN" || test === "NOT IN") {
      const list = Array.isArray(value) ? value : [value]
      if (list.length === 0) return test === "IN" ? "1 = 0" : "1 = 1"
      this.params.push(list)
      return `${safeColumn} ${test} (?)`
    }

    this.params.push(value)
    return `${safeColumn} ${test} ?`
  }

  where = (
    column: string,
    test: WhereOperator,
    value: string | number | boolean | null | readonly (string | number | boolean | null)[]
  ) => {
    this.sql += `WHERE ${this.buildCondition(column, test, value)} `
    return this
  }

  andWhere = (
    column: string,
    test: WhereOperator,
    value: string | number | boolean | null | readonly (string | number | boolean | null)[]
  ) => {
    this.sql += `AND ${this.buildCondition(column, test, value)} `
    return this
  }

  orWhere = (
    column: string,
    test: WhereOperator,
    value: string | number | boolean | null | readonly (string | number | boolean | null)[]
  ) => {
    this.sql += `OR ${this.buildCondition(column, test, value)} `
    return this
  }

  orderBy = (column: string, direction: "ASC" | "DESC" = "ASC") => {
    const safeColumn = this.sanitizeIdentifier(column)
    this.sql += `ORDER BY ${safeColumn} ${direction} `
    return this
  }

  limit = (limit: number, offset: number = 0) => {
    this.sql += `LIMIT ${offset}, ${limit} `
    return this
  }

  raw = (sql: string, params: StdArray) => {
    this.sql = sql
    this.params = params
    return this
  }

  getSqlQuery = () => {
    return {
      sql: this.sql,
      params: this.params
    }
  }

  /**
   * Runs the query and answers mysql2's `[rows, fields]` pair (unchanged, for `const [rows] = await ...execute()`)
   * With an entity class given to the constructor, the rows inside the pair are mapped to instances; without one,
   * their JSON columns are decoded the same way on MySQL and MariaDB (see decodeJsonColumns).
   * To get the rows themselves, use fetch() / fetchOne().
   * The rows are typed `unknown` unless given: `execute<BookRow[]>()`, or use `fetch<T>()`
   * @template R - Type of the first element (rows, or the write result for INSERT / UPDATE / DELETE)
   * @returns {Promise<[R, FieldPacket[]]>} - mysql2 result pair
   */
  execute = async <R = unknown>(): Promise<[R, FieldPacket[]]> => {
    const data = await db.query(this.sql, this.params)
    if (Array.isArray(data) && Array.isArray(data[0]) && typeof this.entity === "function") {
      return [this.mapRows(data[0] as StdArray, data[1]) as R, data[1]]
    }
    if (Array.isArray(data)) await decodeJsonColumns(data[0], data[1])
    return data as unknown as [R, FieldPacket[]]
  }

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
  fetch = async <R = StdObject>(): Promise<R[]> => {
    const [rows, fields] = (await db.query(this.sql, this.params)) as unknown as [unknown, unknown]
    if (!Array.isArray(rows)) return []
    if (typeof this.entity === "function") return this.mapRows(rows as StdArray, fields) as R[]
    return (await decodeJsonColumns(rows, fields)) as R[]
  }

  /**
   * Runs the query and answers its first row, or null (mapped to the entity class, if any)
   * @template R - Row type
   * @returns {Promise<R | null>} - First row or null
   * @example
   * const book = await new QueryBuilder().selectFrom("book").where("isbn", "=", isbn).fetchOne<BookRow>()
   */
  fetchOne = async <R = StdObject>(): Promise<R | null> => {
    const rows = await this.fetch<R>()
    return rows.length > 0 ? rows[0] : null
  }

  /**
   * Maps raw rows to instances of the entity class (default property values, then the row's values; JSON columns
   * answered as strings are parsed, see hydrateEntity)
   * @private
   */
  private mapRows(rows: StdArray, fields?: unknown): StdArray {
    const EntityClass = this.entity as unknown as new () => object
    return rows.map((row) => hydrateEntity(EntityClass, row, fields))
  }
}
