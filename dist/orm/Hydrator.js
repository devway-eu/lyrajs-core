import "reflect-metadata";
import { logger } from "../logger/index.js";
const warnedColumns = new Set();
/** mysql2 field packet type of MySQL's native JSON columns (decoded by the driver) */
const NATIVE_JSON_TYPE = 0xf5;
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
export function decodeJsonValue(value, field, column) {
    var _a;
    if (typeof value !== "string")
        return value;
    if (((_a = field === null || field === void 0 ? void 0 : field.columnType) !== null && _a !== void 0 ? _a : field === null || field === void 0 ? void 0 : field.type) === NATIVE_JSON_TYPE)
        return value;
    try {
        return JSON.parse(value);
    }
    catch (_b) {
        if (!warnedColumns.has(column)) {
            warnedColumns.add(column);
            logger.warn(`JSON column ${column} came back as a string that isn't valid JSON: kept as a string`);
        }
        return value;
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
export function hydrateEntity(EntityClass, row, fields) {
    const entity = Object.assign(new EntityClass(), row);
    if (!row || typeof row !== "object")
        return entity;
    const columns = Reflect.getMetadata("entity:columns", EntityClass.prototype) || [];
    const table = Reflect.getMetadata("entity:table", EntityClass) || EntityClass.name;
    for (const column of columns) {
        const name = column === null || column === void 0 ? void 0 : column.name;
        if (!name || String(column.type).toLowerCase() !== "json")
            continue;
        if (!Object.prototype.hasOwnProperty.call(row, name))
            continue;
        const field = Array.isArray(fields) ? fields.find((f) => (f === null || f === void 0 ? void 0 : f.name) === name) : undefined;
        entity[name] = decodeJsonValue(entity[name], field, `${table}.${name}`);
    }
    return entity;
}
//# sourceMappingURL=Hydrator.js.map