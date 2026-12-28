import "reflect-metadata";
import { logger } from "../logger/index.js";
const warnedColumns = new Set();
/** mysql2 field packet type of MySQL's native JSON columns (decoded by the driver) */
const NATIVE_JSON_TYPE = 0xf5;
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
export function hydrateEntity(EntityClass, row, fields) {
    var _a;
    const entity = Object.assign(new EntityClass(), row);
    if (!row || typeof row !== "object")
        return entity;
    const columns = Reflect.getMetadata("entity:columns", EntityClass.prototype) || [];
    for (const column of columns) {
        const name = column === null || column === void 0 ? void 0 : column.name;
        if (!name || String(column.type).toLowerCase() !== "json")
            continue;
        if (!Object.prototype.hasOwnProperty.call(row, name))
            continue;
        const value = entity[name];
        if (typeof value !== "string")
            continue;
        if (Array.isArray(fields)) {
            const field = fields.find((f) => (f === null || f === void 0 ? void 0 : f.name) === name);
            if (((_a = field === null || field === void 0 ? void 0 : field.columnType) !== null && _a !== void 0 ? _a : field === null || field === void 0 ? void 0 : field.type) === NATIVE_JSON_TYPE)
                continue; // decoded by the driver: a JSON string
        }
        try {
            entity[name] = JSON.parse(value);
        }
        catch (_b) {
            const table = Reflect.getMetadata("entity:table", EntityClass) || EntityClass.name;
            const key = `${table}.${name}`;
            if (!warnedColumns.has(key)) {
                warnedColumns.add(key);
                logger.warn(`JSON column ${key} came back as a string that isn't valid JSON: kept as a string`);
            }
        }
    }
    return entity;
}
//# sourceMappingURL=Hydrator.js.map