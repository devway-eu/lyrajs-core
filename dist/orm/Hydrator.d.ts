import "reflect-metadata";
/** What hydrateEntity reads from mysql2's field packets */
export type FieldInfo = {
    name?: string;
    columnType?: number;
    type?: number;
};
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
export declare function hydrateEntity<T>(EntityClass: new () => T, row: unknown, fields?: unknown): T;
