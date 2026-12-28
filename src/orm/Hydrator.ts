import "reflect-metadata"

import { logger } from "@/core/logger"
import { StdObject } from "@/core/types"

const warnedColumns = new Set<string>()

/** mysql2 field packet type of MySQL's native JSON columns (decoded by the driver) */
const NATIVE_JSON_TYPE = 0xf5

/** What hydrateEntity reads from mysql2's field packets */
export type FieldInfo = { name?: string; columnType?: number; type?: number }

/**
 * Builds an entity instance from a database row
 * Class defaults first, then the row's values. JSON columns (`@Column({ type: "json" })`): the field packet says
 * whether the server sent a native JSON column (MySQL), which the driver already decoded: its value is left alone,
 * strings included (a JSON string value). Any other column type (MariaDB stores JSON as text): a string is parsed.
 * Without field packets, strings are parsed. A string that isn't valid JSON is kept, with one warning per column.
 * @param EntityClass - Entity class
 * @param row - Row from the driver
 * @param fields - mysql2's field packets for the row (the second element of a query's result)
 * @returns The entity instance
 */
export function hydrateEntity<T>(EntityClass: new () => T, row: unknown, fields?: unknown): T {
  const entity = Object.assign(new EntityClass() as object, row) as StdObject
  if (!row || typeof row !== "object") return entity as T

  const columns: StdObject[] = Reflect.getMetadata("entity:columns", EntityClass.prototype) || []
  for (const column of columns) {
    const name = column?.name as string | undefined
    if (!name || String(column.type).toLowerCase() !== "json") continue
    if (!Object.prototype.hasOwnProperty.call(row, name)) continue

    const value = entity[name]
    if (typeof value !== "string") continue
    if (Array.isArray(fields)) {
      const field = (fields as FieldInfo[]).find((f) => f?.name === name)
      if ((field?.columnType ?? field?.type) === NATIVE_JSON_TYPE) continue // decoded by the driver: a JSON string
    }
    try {
      entity[name] = JSON.parse(value)
    } catch {
      const table = Reflect.getMetadata("entity:table", EntityClass) || EntityClass.name
      const key = `${table}.${name}`
      if (!warnedColumns.has(key)) {
        warnedColumns.add(key)
        logger.warn(`JSON column ${key} came back as a string that isn't valid JSON: kept as a string`)
      }
    }
  }
  return entity as T
}
