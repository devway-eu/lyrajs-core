import "reflect-metadata"

import { logger } from "@/core/logger"
import { StdObject } from "@/core/types"

const warnedColumns = new Set<string>()

/** mysql2 field packet type of MySQL's native JSON columns (decoded by the driver) */
const NATIVE_JSON_TYPE = 0xf5

/** What the JSON rule reads from mysql2's field packets (orgTable / orgName: the real table and column, under aliases) */
export type FieldInfo = { name?: string; columnType?: number; type?: number; orgTable?: string; orgName?: string }

/**
 * The JSON column rule, shared by entities (hydrateEntity) and raw rows (decodeJsonColumns)
 * A field the server sent as native JSON (MySQL) was already decoded by the driver: its value is left alone, strings
 * included (a JSON string value). Any other field type (MariaDB stores JSON as text, and so does a query without
 * field packets): a string is parsed. A string that isn't valid JSON is kept, with one warning per column.
 * @param value - The value from the row
 * @param field - Its field packet, if known
 * @param column - `table.column`, for the warning
 * @returns The decoded value, or the value unchanged
 */
export function decodeJsonValue(value: unknown, field: FieldInfo | undefined, column: string): unknown {
  if (typeof value !== "string") return value
  if ((field?.columnType ?? field?.type) === NATIVE_JSON_TYPE) return value
  try {
    return JSON.parse(value)
  } catch {
    if (!warnedColumns.has(column)) {
      warnedColumns.add(column)
      logger.warn(`JSON column ${column} came back as a string that isn't valid JSON: kept as a string`)
    }
    return value
  }
}

/**
 * Builds an entity instance from a database row
 * Class defaults first, then the row's values. JSON columns (`@Column({ type: "json" })`) follow decodeJsonValue's
 * rule, the field being the row's field of the same name.
 * @param EntityClass - Entity class
 * @param row - Row from the driver
 * @param fields - mysql2's field packets for the row (the second element of a query's result)
 * @returns The entity instance
 */
export function hydrateEntity<T>(EntityClass: new () => T, row: unknown, fields?: unknown): T {
  const entity = Object.assign(new EntityClass() as object, row) as StdObject
  if (!row || typeof row !== "object") return entity as T

  const columns: StdObject[] = Reflect.getMetadata("entity:columns", EntityClass.prototype) || []
  const table = Reflect.getMetadata("entity:table", EntityClass) || EntityClass.name
  for (const column of columns) {
    const name = column?.name as string | undefined
    if (!name || String(column.type).toLowerCase() !== "json") continue
    if (!Object.prototype.hasOwnProperty.call(row, name)) continue

    const field = Array.isArray(fields) ? (fields as FieldInfo[]).find((f) => f?.name === name) : undefined
    entity[name] = decodeJsonValue(entity[name], field, `${table}.${name}`)
  }
  return entity as T
}
