import "reflect-metadata";
import path from "path";
import { DatabaseConfig } from "../config/DatabaseConfig.js";
import { logger } from "../logger/index.js";
import { importEntityFolder } from "../orm/entityFolder.js";
import { decodeJsonValue } from "../orm/Hydrator.js";
/**
 * JSON columns of raw query rows (F30)
 * MariaDB stores JSON as LONGTEXT and sends it as text, with nothing in the field packet marking it as JSON; MySQL 8
 * sends native JSON, which mysql2 decodes. Raw rows are made the same on both: a field whose orgTable / orgName (the
 * real table and column, kept under aliases) is a column declared `@Column({ type: "json" })` goes through
 * decodeJsonValue, the rule entities use. Native JSON fields are skipped by that rule, so MySQL rows stay untouched.
 */
/** Entity classes with at least one JSON column, recorded by @Column as entity modules are imported */
const jsonEntityClasses = new Set();
/** table (lowercase) -> its JSON columns (lowercase); rebuilt when a class registered since the last build */
let tables = null;
/** The entity folder import, run once in a process */
let folderLoad = null;
/** Field types MariaDB sends JSON (LONGTEXT) as: the BLOB / TEXT family. Only these can call for the folder load. */
const TEXT_FIELD_TYPES = new Set([249, 250, 251, 252]);
/**
 * Records an entity class holding a JSON column (called by @Column)
 * @internal
 */
export function registerJsonColumnEntity(EntityClass) {
    jsonEntityClasses.add(EntityClass);
    tables = null;
}
function jsonColumnsByTable() {
    var _a;
    if (tables)
        return tables;
    const map = new Map();
    for (const EntityClass of jsonEntityClasses) {
        // Read now, not at @Column time: @Table runs after the property decorators
        const table = String(Reflect.getMetadata("entity:table", EntityClass) || EntityClass.name).toLowerCase();
        const columns = Reflect.getMetadata("entity:columns", EntityClass.prototype) || [];
        const names = (_a = map.get(table)) !== null && _a !== void 0 ? _a : new Set();
        for (const column of columns) {
            if ((column === null || column === void 0 ? void 0 : column.name) && String(column.type).toLowerCase() === "json")
                names.add(String(column.name).toLowerCase());
        }
        map.set(table, names);
    }
    tables = map;
    return map;
}
/** database.yaml `entity_dir` (relative to the project folder), else src/entity */
function entityFolderPath() {
    var _a;
    let configured;
    try {
        configured = (_a = new DatabaseConfig().getConfig()) === null || _a === void 0 ? void 0 : _a.entity_dir;
    }
    catch (_b) {
        configured = undefined;
    }
    const dir = typeof configured === "string" && configured.trim() ? configured.trim() : path.join("src", "entity");
    return path.resolve(process.cwd(), dir);
}
/**
 * Imports the app's entity folder once, so entities that no module imported yet (imported as types only, scripts,
 * jobs) are known: their @Column decorators register them
 */
function loadEntityFolderOnce() {
    folderLoad !== null && folderLoad !== void 0 ? folderLoad : (folderLoad = (async () => {
        const folder = entityFolderPath();
        for (const { file, error } of await importEntityFolder(folder)) {
            if (error)
                logger.warn(`JSON columns: could not import entity ${path.join(folder, file)}: ${String(error)}`);
        }
    })());
    return folderLoad;
}
const isNative = (field) => { var _a; return ((_a = field.columnType) !== null && _a !== void 0 ? _a : field.type) === 0xf5; };
const fieldType = (field) => { var _a, _b; return (_b = (_a = field.columnType) !== null && _a !== void 0 ? _a : field.type) !== null && _b !== void 0 ? _b : -1; };
/** The fields of one result set to decode: keyed by their name, the last of a name winning as in mysql2's rows */
async function jsonFields(fields) {
    const byName = new Map();
    for (const field of fields) {
        if (field && typeof field.name === "string")
            byName.set(field.name, field);
    }
    const candidates = [...byName.values()].filter((f) => f.orgTable && f.orgName && !isNative(f));
    if (candidates.length === 0)
        return [];
    let map = jsonColumnsByTable();
    const unknownTable = candidates.some((f) => TEXT_FIELD_TYPES.has(fieldType(f)) && !map.has(f.orgTable.toLowerCase()));
    if (unknownTable) {
        // The first time: imports the folder; later (or while another query runs it): the same, settled promise
        await loadEntityFolderOnce();
        map = jsonColumnsByTable();
    }
    return candidates
        .filter((f) => { var _a; return (_a = map.get(f.orgTable.toLowerCase())) === null || _a === void 0 ? void 0 : _a.has(f.orgName.toLowerCase()); })
        .map((field) => ({ name: field.name, field, column: `${field.orgTable}.${field.orgName}` }));
}
async function decodeResultSet(rows, fields) {
    const decoders = await jsonFields(fields);
    if (decoders.length === 0)
        return;
    for (const row of rows) {
        if (!row || typeof row !== "object")
            continue;
        const record = row;
        for (const { name, field, column } of decoders) {
            if (Object.prototype.hasOwnProperty.call(record, name))
                record[name] = decodeJsonValue(record[name], field, column);
        }
    }
}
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
export async function decodeJsonColumns(rows, fields) {
    if (!Array.isArray(rows) || !Array.isArray(fields))
        return rows;
    if (fields.some((f) => Array.isArray(f))) {
        for (let i = 0; i < rows.length; i++) {
            if (Array.isArray(rows[i]) && Array.isArray(fields[i]))
                await decodeResultSet(rows[i], fields[i]);
        }
        return rows;
    }
    await decodeResultSet(rows, fields);
    return rows;
}
//# sourceMappingURL=jsonColumns.js.map