import "reflect-metadata";
/** What the JSON rule reads from mysql2's field packets (orgTable / orgName: the real table and column, under aliases) */
export type FieldInfo = {
    name?: string;
    columnType?: number;
    type?: number;
    orgTable?: string;
    orgName?: string;
};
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
export declare function decodeJsonValue(value: unknown, field: FieldInfo | undefined, column: string): unknown;
/**
 * Builds an entity instance from a database row
 * Class defaults first, then the row's values. JSON columns (`@Column({ type: "json" })`) follow decodeJsonValue's
 * rule, the field being the row's field of the same name.
 * @param EntityClass - Entity class
 * @param row - Row from the driver
 * @param fields - mysql2's field packets for the row (the second element of a query's result)
 * @returns The entity instance
 */
export declare function hydrateEntity<T>(EntityClass: new () => T, row: unknown, fields?: unknown): T;
