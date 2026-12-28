import "reflect-metadata";
import { logger } from "../logger/index.js";
/**
 * DataFormatter class
 * Formats entity data according to database column type metadata
 * Converts values to appropriate JavaScript types based on SQL column types
 */
const warnedColumns = new Set();
export class DataFormatter {
    /**
     * A string holding a JSON object or array, given to a JSON column, is almost always an object encoded by hand:
     * it is stored as a JSON string (encoded twice, not queryable with JSON_EXTRACT). Warns once per column.
     * @private
     */
    static warnIfEncoded(entity, property, value) {
        const trimmed = value.trim();
        if (!trimmed.startsWith("{") && !trimmed.startsWith("["))
            return;
        try {
            const parsed = JSON.parse(trimmed);
            if (parsed === null || typeof parsed !== "object")
                return;
        }
        catch (_a) {
            return;
        }
        const table = Reflect.getMetadata("entity:table", entity.constructor) || entity.constructor.name || "entity";
        const key = `${table}.${property}`;
        if (warnedColumns.has(key))
            return;
        warnedColumns.add(key);
        logger.warn(`JSON column ${key} was given a string holding JSON: stored as a JSON string (double encoding). ` +
            "Pass the object itself, save() encodes it.");
    }
    /**
     * Formats entity data based on column metadata
     * Converts database values to appropriate JavaScript types (Date, number, string, etc.)
     * Handles nullable columns and various SQL data types
     * Only includes properties that have @Column() decorator
     * @param {Entity<StdObject> | StdObject} entity - Entity instance to format
     * @returns {StdObject} - Formatted entity with properly typed values (only decorated columns)
     * @example
     * const formattedUser = DataFormatter.getFormattedEntityData(rawUser)
     * // Date strings become Date objects, numeric strings become numbers, etc.
     * // Non-decorated properties (like Category.posts) are excluded
     */
    /**
     * Formats an entity's values for the database, from its @Column metadata
     * @param entity - Entity instance or plain object
     * @param EntityClass - Entity class to read the metadata from (default: the value's own class). A repository passes
     *   its entity class, so a plain object (`save({ ... })`) is formatted like an instance.
     */
    static getFormattedEntityData(entity, EntityClass = entity.constructor) {
        // Note: Column decorator stores metadata on the prototype, not the instance
        const columns = Reflect.getMetadata("entity:columns", EntityClass.prototype);
        const formattedEntity = new EntityClass();
        for (const [property, value] of Object.entries(entity)) {
            const columnInfo = columns === null || columns === void 0 ? void 0 : columns.find((col) => col.name === property);
            // Skip properties without @Column() decorator (e.g., relationship properties, methods)
            if (!columnInfo) {
                continue;
            }
            const { type, nullable } = columnInfo;
            switch (type.toLowerCase()) {
                case "date":
                case "time":
                case "year":
                case "datetime":
                case "timestamp":
                    ;
                    formattedEntity[property] = value !== null && value !== undefined ? new Date(value) : null;
                    break;
                case "tinyint":
                case "smallint":
                case "mediumint":
                case "int":
                case "integer":
                case "bigint":
                    ;
                    formattedEntity[property] = value !== null && value !== undefined ? parseInt(value) : null;
                    break;
                case "float":
                case "double":
                case "decimal":
                    ;
                    formattedEntity[property] = value !== null && value !== undefined ? parseFloat(value) : null;
                    break;
                case "char":
                case "varchar":
                case "tinytext":
                case "text":
                case "mediumtext":
                case "longtext":
                case "tinyblob":
                case "blob":
                case "mediumblob":
                case "longblob":
                    ;
                    formattedEntity[property] = value !== null && value !== undefined ? String(value) : null;
                    break;
                case "json":
                    if (typeof value === "string")
                        DataFormatter.warnIfEncoded(entity, property, value);
                    formattedEntity[property] = value !== null && value !== undefined ? JSON.stringify(value) : null;
                    break;
                default:
                    ;
                    formattedEntity[property] = value;
                    break;
            }
        }
        return formattedEntity;
    }
}
//# sourceMappingURL=DataFormatter.js.map