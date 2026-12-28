import type { ColumnDefinition, NarrowingIssue } from "../interfaces/types"
import { canonicalDefault, formatColumnDefault, sqlString } from "../generator/columnDefault"

/**
 * Column definitions in migrations (F27): canonical comparison (no phantom changes between what the entity declares
 * and what MySQL / MariaDB report), full SQL definitions for MODIFY / CHANGE COLUMN, and narrowing classification.
 */

const INTEGER_RANK: Record<string, number> = { bool: 1, tinyint: 1, smallint: 2, mediumint: 3, int: 4, bigint: 5 }
const STRING_TYPES = new Set(["char", "varchar", "tinytext", "text", "mediumtext", "longtext", "enum", "set"])
const TEXT_BYTES: Record<string, number> = { tinytext: 255, text: 65535, mediumtext: 16777215, longtext: 4294967295 }
const SIZED_STRING = new Set(["char", "varchar", "binary", "varbinary"])
const DATETIME = new Set(["timestamp", "datetime"])

type Canonical = {
  base: string
  family: string
  length?: number
  precision?: number
  scale?: number
  enumValues?: string[]
  nullable: boolean
  default: string | null
  autoIncrement: boolean
}

/** Base type: bool for BOOL / tinyint(1), int for INTEGER, bigint for relations, lowercase */
export function baseType(column: ColumnDefinition): string {
  const type = String(column.type).toLowerCase().trim()
  if (type === "boolean") return "bool"
  if (type === "integer") return "int"
  if (type === "relation") return "bigint"
  if (type === "numeric" || type === "dec") return "decimal"
  if (type === "tinyint" && /^tinyint\(1\)/i.test(column.columnType ?? "")) return "bool"
  return type
}

const familyOf = (base: string) =>
  base in INTEGER_RANK ? "integer" : base === "decimal" ? "decimal" : base === "float" || base === "double" ? "float"
    : STRING_TYPES.has(base) ? "string" : base === "json" ? "json"
      : ["date", "datetime", "timestamp", "time", "year"].includes(base) ? "date" : "binary"

const parseSize = (size: unknown): [number | undefined, number | undefined] => {
  if (size === undefined || size === null || size === "") return [undefined, undefined]
  const [p, s] = String(size).split(",").map((v) => Number(v.trim()))
  return [Number.isFinite(p) ? p : undefined, Number.isFinite(s) ? s : undefined]
}

const enumValuesOf = (column: ColumnDefinition): string[] | undefined => {
  if (Array.isArray(column.enumValues) && column.enumValues.length > 0) return column.enumValues
  const match = (column.columnType ?? "").match(/^(?:enum|set)\((.*)\)$/i)
  if (!match) return undefined
  return [...match[1].matchAll(/'((?:[^']|'')*)'/g)].map((m) => m[1].replace(/''/g, "'"))
}

/** A column as comparable values */
export function canonicalColumn(column: ColumnDefinition): Canonical {
  const base = baseType(column)
  const family = familyOf(base)
  const canonical: Canonical = {
    base,
    family,
    nullable: column.primary ? false : column.nullable !== false,
    default: canonicalDefault(column.default, base),
    autoIncrement: family === "integer" && !!column.autoIncrement
  }
  if (SIZED_STRING.has(base)) {
    const declared = Number(column.length)
    canonical.length = Number.isFinite(declared) && declared > 0 ? declared : base === "varchar" ? 255 : 1
  }
  if (base === "decimal") {
    const [p, s] = column.precision !== undefined && column.precision !== null ? [Number(column.precision), Number(column.scale ?? 0)] : parseSize(column.length)
    canonical.precision = p ?? 10
    canonical.scale = s ?? 0
  }
  if (base === "enum" || base === "set") canonical.enumValues = enumValuesOf(column)
  return canonical
}

export type ColumnDifferences = { type: boolean; nullable: boolean; default: boolean; autoIncrement: boolean }

/** What differs between the database's column and the entity's */
export function compareColumns(current: ColumnDefinition, desired: ColumnDefinition): ColumnDifferences {
  const a = canonicalColumn(current)
  const b = canonicalColumn(desired)
  return {
    type:
      a.base !== b.base ||
      a.length !== b.length ||
      a.precision !== b.precision ||
      a.scale !== b.scale ||
      (a.enumValues ?? []).join("\u0000") !== (b.enumValues ?? []).join("\u0000"),
    nullable: a.nullable !== b.nullable,
    default: a.default !== b.default,
    autoIncrement: a.autoIncrement !== b.autoIncrement
  }
}

/** Type as SQL, from a canonical type (and the database's UNSIGNED when kept) */
export function sqlType(column: ColumnDefinition): string {
  const c = canonicalColumn(column)
  if (c.base === "bool") return "BOOL"
  if (SIZED_STRING.has(c.base)) return `${c.base.toUpperCase()}(${c.length})`
  if (c.base === "decimal") return `DECIMAL(${c.precision},${c.scale})`
  if (c.base === "enum" || c.base === "set") return `${c.base.toUpperCase()}(${(c.enumValues ?? []).map(sqlString).join(",")})`
  return c.base.toUpperCase()
}

/** The default to write for a column: from the entity, or the database's (reported in MySQL's / MariaDB's form) */
const defaultFor = (column: ColumnDefinition) => {
  if (!column.columnType) return column.default
  const value = canonicalDefault(column.default, baseType(column))
  if (value === null) return undefined
  if (baseType(column) === "json") {
    try {
      return JSON.parse(value)
    } catch {
      return value
    }
  }
  return value
}

/**
 * Full SQL definition of a column (no name), as MODIFY / CHANGE COLUMN need it (MySQL drops what isn't restated)
 * The type, nullability, default and AUTO_INCREMENT come from `column`; UNSIGNED, charset, collation, ON UPDATE and
 * the comment, which entities don't model, come from `kept` (the database's column).
 * @throws {Error} - On an invalid default (see formatColumnDefault)
 */
export function sqlDefinition(
  column: ColumnDefinition,
  kept: ColumnDefinition | undefined,
  context: { table: string; serverVersion?: string }
): string {
  const c = canonicalColumn(column)
  const parts = [sqlType(column)]

  if (kept?.unsigned && (c.family === "integer" || c.family === "decimal" || c.family === "float") && c.base !== "bool") {
    parts.push("UNSIGNED")
  }
  if (c.family === "string" && kept?.charset) parts.push(`CHARACTER SET ${kept.charset}`)
  if (c.family === "string" && kept?.collation) parts.push(`COLLATE ${kept.collation}`)

  parts.push(c.nullable ? "NULL" : "NOT NULL")
  if (c.autoIncrement) parts.push("AUTO_INCREMENT")

  const value = defaultFor(column)
  const defaultSql = formatColumnDefault({ ...column, nullable: c.nullable, default: value }, context)
  if (defaultSql !== null && !(defaultSql === "NULL" && c.nullable)) parts.push(`DEFAULT ${defaultSql}`)

  if (kept?.onUpdate && DATETIME.has(c.base)) parts.push(`ON UPDATE ${kept.onUpdate}`)
  if (kept?.comment) parts.push(`COMMENT ${sqlString(kept.comment)}`)
  return parts.join(" ")
}

const q = (name: string) => `\`${name}\``

/** [signed min, signed max, unsigned max] per integer rank (strings: BIGINT exceeds Number) */
const INTEGER_RANGES: Record<number, [string, string, string]> = {
  1: ["-128", "127", "255"],
  2: ["-32768", "32767", "65535"],
  3: ["-8388608", "8388607", "16777215"],
  4: ["-2147483648", "2147483647", "4294967295"],
  5: ["-9223372036854775808", "9223372036854775807", "18446744073709551615"]
}

const integerRange = (rank: number, unsigned: boolean): [string, string] => {
  const [min, max, unsignedMax] = INTEGER_RANGES[rank]
  return unsigned ? ["0", unsignedMax] : [min, max]
}

const maxChars = (c: Canonical): number | undefined => {
  if (SIZED_STRING.has(c.base)) return c.length
  if (c.base in TEXT_BYTES) return TEXT_BYTES[c.base]
  if (c.enumValues) return Math.max(0, ...c.enumValues.map((v) => v.length))
  return undefined
}

/**
 * Narrowing issues of a column change (data that can fail the migration or be lost), each with the query that finds
 * the rows in the way (null: a conversion no single query can check)
 */
export function narrowingIssues(table: string, current: ColumnDefinition, desired: ColumnDefinition): NarrowingIssue[] {
  const a = canonicalColumn(current)
  const b = canonicalColumn(desired)
  const col = q(desired.name)
  const from = `${q(table)} WHERE`
  const count = (where: string) => `SELECT COUNT(*) FROM ${from} ${where}`
  const issues: NarrowingIssue[] = []

  if (a.nullable && !b.nullable) issues.push({ reason: "NULL to NOT NULL", query: count(`${col} IS NULL`) })

  if (b.family === "json" && a.family !== "json") {
    issues.push({ reason: `${a.base.toUpperCase()} to JSON`, query: count(`${col} IS NOT NULL AND NOT JSON_VALID(${col})`) })
    return issues
  }

  if (a.family === "integer" && b.family === "integer") {
    const ra = INTEGER_RANK[a.base]
    const rb = INTEGER_RANK[b.base]
    if (rb < ra) {
      const [min, max] = integerRange(rb, !!current.unsigned && b.base !== "bool")
      issues.push({ reason: `${a.base.toUpperCase()} to ${b.base.toUpperCase()}`, query: count(`${col} NOT BETWEEN ${min} AND ${max}`) })
    }
    return issues
  }

  if (a.family === "decimal" && b.family === "decimal") {
    const p = b.precision as number
    const s = b.scale as number
    if (p < (a.precision as number) || s < (a.scale as number)) {
      issues.push({
        reason: `DECIMAL(${a.precision},${a.scale}) to DECIMAL(${p},${s})`,
        query: count(`${col} <> ROUND(${col}, ${s}) OR ABS(${col}) >= POW(10, ${p - s})`)
      })
    }
    return issues
  }

  if (a.family === "string" && b.family === "string") {
    if (b.enumValues) {
      const allowed = new Set(b.enumValues)
      if (a.enumValues) {
        const removed = a.enumValues.filter((v) => !allowed.has(v))
        if (removed.length > 0) issues.push({ reason: `ENUM values removed (${removed.join(", ")})`, query: count(`${col} IN (${removed.map(sqlString).join(", ")})`) })
      } else {
        issues.push({ reason: `${a.base.toUpperCase()} to ENUM`, query: count(`${col} IS NOT NULL AND ${col} NOT IN (${b.enumValues.map(sqlString).join(", ")})`) })
      }
      return issues
    }
    const before = maxChars(a)
    const after = maxChars(b)
    if (before !== undefined && after !== undefined && after < before) {
      const measure = SIZED_STRING.has(b.base) ? "CHAR_LENGTH" : "LENGTH"
      issues.push({ reason: `${a.base.toUpperCase()}${a.length ? `(${a.length})` : ""} to ${sqlType(desired)}`, query: count(`${measure}(${col}) > ${after}`) })
    }
    return issues
  }

  if (a.family !== b.family || (a.base !== b.base && a.family !== "date")) {
    if (a.base !== b.base) issues.push({ reason: `${a.base.toUpperCase()} to ${b.base.toUpperCase()}`, query: null })
  }
  return issues
}
