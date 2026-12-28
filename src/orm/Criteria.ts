import { StdArray } from "@/core/types"

/**
 * Operators accepted on one column in repository criteria (`findBy`, `findOneBy`, `count`)
 * Several operators on one column are AND-joined: `{ score: { $gte: 1, $lt: 10 } }`.
 * - `$eq: null` → `IS NULL`, `$ne: null` → `IS NOT NULL` (explicit null only, see Criteria)
 * - `$in: []` matches nothing, `$nin: []` filters nothing
 * - any operator given `undefined`, and any other operator given `null`, matches nothing (`1 = 0`)
 */
export type CriteriaOperators<V> = {
  $eq?: V | null
  $ne?: V | null
  $gt?: V
  $gte?: V
  $lt?: V
  $lte?: V
  $like?: string
  $notLike?: string
  $in?: readonly V[]
  $nin?: readonly V[]
}

/**
 * Criteria for repository queries (`findBy`, `findOneBy`, `count`)
 * Keys are AND-joined. A value is either a plain value (equality) or an operator object; `$or` / `$and` take
 * arrays of criteria and can be nested.
 *
 * **A plain `null` or `undefined` value matches nothing** (`1 = 0`), it is NOT `IS NULL`. The framework can't tell
 * a written `null` from a variable that happens to be missing at runtime (a key absent from a token, an empty form
 * field...). If a missing value meant `IS NULL`, `findOneBy({ token: decoded.sessionId })` with no `sessionId`
 * would match every row whose `token` is NULL: an authentication bypass hidden in normal-looking code. A missing
 * value must never widen a query. To ask for NULL, say so: `{ deleted_at: { $eq: null } }` (`IS NULL`),
 * `{ deleted_at: { $ne: null } }` (`IS NOT NULL`).
 *
 * Refused with an error (before any query): unknown `$` operators, operators mixed with plain keys, plain objects
 * or arrays as values (use `$in`, or `$eq` with `JSON.stringify` for a JSON value), functions.
 * @example
 * await postRepository.findBy({
 *   deleted_at: { $eq: null },
 *   id: { $in: ids },
 *   $or: [{ owner: userId }, { visibility: "public" }]
 * })
 */
export type Criteria<T> = {
  [K in keyof T]?: T[K] | null | undefined | CriteriaOperators<T[K]>
} & {
  $or?: Criteria<T>[]
  $and?: Criteria<T>[]
}

const COMPARISONS: Record<string, string> = {
  $eq: "=",
  $ne: "!=",
  $gt: ">",
  $gte: ">=",
  $lt: "<",
  $lte: "<=",
  $like: "LIKE",
  $notLike: "NOT LIKE"
}
const LIST_OPERATORS: Record<string, string> = { $in: "IN", $nin: "NOT IN" }
const MATCH_NOTHING = "1 = 0"
const MATCH_ALL = "1 = 1"

type Compiled = { sql: string; params: StdArray }

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  !(value instanceof Date) &&
  !Buffer.isBuffer(value) &&
  !ArrayBuffer.isView(value)

/**
 * Compiles criteria into an SQL condition with `?` placeholders and its parameters
 * Identifiers go through `quoteIdentifier` (which must refuse anything but a plain identifier).
 * @param criteria - Criteria object
 * @param quoteIdentifier - Validates and quotes a column name
 * @returns The condition (no WHERE keyword, "" for empty criteria) and its parameters, in order
 * @throws {Error} - On unknown operators, operators mixed with plain keys, plain objects / arrays / functions as values
 */
export function compileCriteria(criteria: object, quoteIdentifier: (name: string) => string): Compiled {
  const parts = compileGroup(criteria as Record<string, unknown>, quoteIdentifier)
  return {
    sql: parts.map((p) => p.sql).join(" AND "),
    params: parts.flatMap((p) => p.params)
  }
}

/** Conditions of one criteria object (to be AND-joined) */
function compileGroup(criteria: Record<string, unknown>, quote: (name: string) => string): Compiled[] {
  if (!isPlainObject(criteria)) {
    throw new Error("Criteria must be an object")
  }

  const parts: Compiled[] = []
  for (const [key, value] of Object.entries(criteria)) {
    if (key === "$or" || key === "$and") {
      parts.push(compileLogical(key, value, quote))
    } else if (key.startsWith("$")) {
      throw new Error(`Unknown operator "${key}" in criteria`)
    } else {
      parts.push(compileColumn(key, value, quote))
    }
  }
  return parts
}

/** $or / $and: an array of criteria objects */
function compileLogical(key: "$or" | "$and", value: unknown, quote: (name: string) => string): Compiled {
  if (!Array.isArray(value)) {
    throw new Error(`${key} expects an array of criteria objects`)
  }
  if (value.length === 0) {
    return { sql: key === "$or" ? MATCH_NOTHING : MATCH_ALL, params: [] }
  }

  const branches = value.map((item) => {
    if (!isPlainObject(item)) throw new Error(`${key} expects an array of criteria objects`)
    const parts = compileGroup(item, quote)
    if (parts.length === 0) return { sql: MATCH_ALL, params: [] }
    if (parts.length === 1) return parts[0]
    return { sql: `(${parts.map((p) => p.sql).join(" AND ")})`, params: parts.flatMap((p) => p.params) }
  })

  const joiner = key === "$or" ? " OR " : " AND "
  return { sql: `(${branches.map((b) => b.sql).join(joiner)})`, params: branches.flatMap((b) => b.params) }
}

/** One column: a plain value or an operator object */
function compileColumn(column: string, value: unknown, quote: (name: string) => string): Compiled {
  const quoted = quote(column)

  // A missing value matches nothing (see Criteria: never IS NULL)
  if (value === null || value === undefined) return { sql: MATCH_NOTHING, params: [] }

  if (typeof value === "function") {
    throw new Error(`Criteria value for "${column}" is a function`)
  }
  if (Array.isArray(value)) {
    throw new Error(`Criteria value for "${column}" is an array: use { $in: [...] }`)
  }
  if (!isPlainObject(value)) {
    return { sql: `${quoted} = ?`, params: [value] }
  }

  const keys = Object.keys(value)
  const operatorKeys = keys.filter((k) => k.startsWith("$"))
  if (keys.length === 0 || operatorKeys.length === 0) {
    throw new Error(
      `Criteria value for "${column}" is a plain object: use an operator ({ $eq: ... }, with JSON.stringify for a JSON value)`
    )
  }
  if (operatorKeys.length !== keys.length) {
    throw new Error(`Criteria value for "${column}" mixes operators and plain keys`)
  }

  const parts = operatorKeys.map((op) => compileOperator(quoted, column, op, value[op]))
  if (parts.length === 1) return parts[0]
  return { sql: `(${parts.map((p) => p.sql).join(" AND ")})`, params: parts.flatMap((p) => p.params) }
}

function compileOperator(quoted: string, column: string, op: string, operand: unknown): Compiled {
  if (op in LIST_OPERATORS) {
    if (operand === null || operand === undefined) return { sql: MATCH_NOTHING, params: [] }
    if (!Array.isArray(operand)) throw new Error(`${op} expects an array (column "${column}")`)
    if (operand.length === 0) return { sql: op === "$in" ? MATCH_NOTHING : MATCH_ALL, params: [] }
    return { sql: `${quoted} ${LIST_OPERATORS[op]} (?)`, params: [operand] }
  }

  if (op in COMPARISONS) {
    if (operand === undefined) return { sql: MATCH_NOTHING, params: [] }
    if (operand === null) {
      if (op === "$eq") return { sql: `${quoted} IS NULL`, params: [] }
      if (op === "$ne") return { sql: `${quoted} IS NOT NULL`, params: [] }
      return { sql: MATCH_NOTHING, params: [] }
    }
    if (typeof operand === "function" || Array.isArray(operand) || isPlainObject(operand)) {
      throw new Error(`${op} expects a single value (column "${column}")`)
    }
    return { sql: `${quoted} ${COMPARISONS[op]} ?`, params: [operand] }
  }

  throw new Error(`Unknown operator "${op}" in criteria (column "${column}")`)
}
