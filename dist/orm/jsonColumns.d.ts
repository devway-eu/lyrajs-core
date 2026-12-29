import "reflect-metadata";
/**
 * Records an entity class holding a JSON column (called by @Column)
 * @internal
 */
export declare function registerJsonColumnEntity(EntityClass: abstract new (...args: never[]) => unknown): void;
/**
 * Decodes the JSON columns of raw rows in place, the way entities decode them (QueryBuilder does it for raw queries;
 * call it for rows read with `db.query`)
 * A field is decoded when its orgTable / orgName is a column declared `@Column({ type: "json" })` on an entity and the
 * server didn't send it as native JSON (MariaDB's text, not MySQL 8's JSON): a string value is parsed once, invalid
 * JSON kept with one warning per column. Computed values (JSON_EXTRACT, COALESCE...), derived tables and UNIONs carry
 * no orgTable / orgName on MariaDB and are left as they are. Several result sets (multiple statements, CALL) are
 * decoded with their own fields; write results are left alone.
 * Entities that no module imported yet: the entity folder (database.yaml `entity_dir`, default src/entity) is imported
 * once, the first time a result names a table that isn't known.
 * @param rows - The rows (mysql2's first element)
 * @param fields - mysql2's field packets (the second element)
 * @returns The same rows
 * @example
 * const [rows, fields] = await db.query("SELECT b.metadata AS m FROM book b", [])
 * await decodeJsonColumns(rows, fields)
 */
export declare function decodeJsonColumns<R>(rows: R, fields: unknown): Promise<R>;
