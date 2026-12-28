import "reflect-metadata";
import { Entity } from "../orm/Entity.js";
import { StdObject } from "../types/index.js";
export declare class DataFormatter {
    /**
     * A string holding a JSON object or array, given to a JSON column, is almost always an object encoded by hand:
     * it is stored as a JSON string (encoded twice, not queryable with JSON_EXTRACT). Warns once per column.
     * @private
     */
    private static warnIfEncoded;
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
    static getFormattedEntityData(entity: Entity<StdObject> | StdObject, EntityClass?: new (data?: StdObject) => StdObject): StdObject;
}
