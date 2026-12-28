import "reflect-metadata";
import * as fs from "node:fs";
import * as path from "node:path";
import * as process from "node:process";
import { resolve } from "path";
import { createHash } from "node:crypto";
import { DatabaseSchema } from '../interfaces/DatabaseSchema.js';
/**
 * EntitySchemaBuilder
 * Reads entity classes and builds a DatabaseSchema from their metadata
 */
/** MySQL / MariaDB identifier limit */
const MAX_IDENTIFIER_LENGTH = 64;
/**
 * Index name: idx_<table>_<col1>_<col2>..., shortened with a stable hash past 64 characters
 */
export function indexName(tableName, columns) {
    const name = `idx_${tableName}_${columns.join("_")}`;
    if (name.length <= MAX_IDENTIFIER_LENGTH)
        return name;
    const hash = createHash("sha1").update(name).digest("hex").slice(0, 8);
    return `${name.slice(0, MAX_IDENTIFIER_LENGTH - 9)}_${hash}`;
}
const INTEGER_KEY_TYPES = new Set(["tinyint", "smallint", "mediumint", "int", "integer", "bigint"]);
/**
 * AUTO_INCREMENT for a column, from its primary key strategy (@Column({ generated })), checked
 * @throws {Error} - generated on a non-key column, "uuid" on a column that can't hold one, "increment" on a non-integer
 */
function primaryKeyAutoIncrement(entityName, col) {
    const type = String(col.type).toLowerCase();
    const where = `Entity ${entityName}.${col.name}`;
    if (col.generated !== undefined && !col.pk) {
        throw new Error(`${where}: "generated" is only for the primary key`);
    }
    if (!col.pk)
        return false;
    if (col.generated === "uuid") {
        const size = Number(col.size);
        if ((type !== "char" && type !== "varchar") || !(size >= 36)) {
            throw new Error(`${where}: generated "uuid" needs a char / varchar column of at least 36 characters (size: 36)`);
        }
        return false;
    }
    if (col.generated === "increment" && !INTEGER_KEY_TYPES.has(type)) {
        throw new Error(`${where}: generated "increment" (AUTO_INCREMENT) needs an integer column`);
    }
    if (col.generated === false)
        return false;
    return INTEGER_KEY_TYPES.has(type);
}
export class EntitySchemaBuilder {
    /**
     * Build a DatabaseSchema from all entities in src/entity folder
     */
    async buildSchemaFromEntities() {
        const entities = await this.getEntities();
        const schema = new DatabaseSchema();
        for (const entity of entities) {
            const table = this.buildTableDefinition(entity);
            schema.addTable(table);
        }
        return schema;
    }
    /**
     * Build a TableDefinition from an entity instance
     */
    buildTableDefinition(entity) {
        // Note: Table decorator stores metadata on constructor, Column decorator on prototype
        const constructor = typeof entity === 'function' ? entity : entity.constructor;
        const tableName = Reflect.getMetadata("entity:table", constructor) || constructor.name.toLowerCase();
        const columns = Reflect.getMetadata("entity:columns", constructor.prototype) || [];
        // Convert entity columns to ColumnDefinition[]
        const columnDefs = columns
            .filter((col) => {
            if (!col) {
                console.warn(`Warning: Found undefined column in entity ${tableName}`);
                return false;
            }
            if (!col.name) {
                console.warn(`Warning: Found column without name in entity ${tableName}:`, col);
                return false;
            }
            if (!col.type) {
                console.warn(`Warning: Found column ${col.name} without type in entity ${tableName}`);
                return false;
            }
            return true;
        })
            .map((col) => {
            var _a, _b, _c;
            return ({
                name: col.name,
                type: col.type.toLowerCase() === 'relation' ? 'bigint' : col.type.toLowerCase(),
                length: col.size,
                nullable: (_a = col.nullable) !== null && _a !== void 0 ? _a : true,
                default: col.default,
                primary: (_b = col.pk) !== null && _b !== void 0 ? _b : false,
                unique: (_c = col.unique) !== null && _c !== void 0 ? _c : false,
                autoIncrement: primaryKeyAutoIncrement(constructor.name, col),
                comment: undefined,
                enumValues: col.enumValues // Include enum values for ENUM columns
            });
        });
        // Build indexes (from unique columns and foreign keys)
        const indexes = [];
        // Add unique indexes
        const uniqueColumns = columns.filter((col) => col.unique);
        uniqueColumns.forEach((col) => {
            if (!col.name)
                return;
            indexes.push({
                name: indexName(tableName, [col.name]),
                columns: [col.name],
                unique: true,
                type: 'BTREE'
            });
        });
        // Composite indexes declared on @Table({ unique, indexes })
        indexes.push(...this.declaredIndexes(constructor, tableName, columnDefs, indexes));
        // Add indexes for foreign keys
        const fks = columns.filter((col) => col.fk === true);
        fks.forEach((fk) => {
            if (!fk.name)
                return;
            const reference = fk.references ? fk.references.split(".") : null;
            if (reference) {
                indexes.push({
                    name: `fk_${tableName}_${fk.name}`,
                    columns: [fk.name],
                    unique: false,
                    type: 'BTREE'
                });
            }
        });
        // Build foreign keys
        const foreignKeys = [];
        fks.forEach((fk) => {
            if (!fk.name)
                return;
            const reference = fk.references ? fk.references.split(".") : null;
            if (reference && reference.length === 2) {
                foreignKeys.push({
                    name: `fk_${tableName}_${fk.name}`,
                    column: fk.name,
                    referencedTable: reference[0].toLowerCase(),
                    referencedColumn: reference[1],
                    onUpdate: fk.onUpdate || 'CASCADE',
                    onDelete: fk.onDelete || 'RESTRICT'
                });
            }
        });
        return {
            name: tableName,
            columns: columnDefs,
            indexes,
            foreignKeys
        };
    }
    /**
     * Indexes declared on @Table({ unique, indexes }), checked against the entity's columns
     * @throws {Error} - On an unknown column, an empty list, a column listed twice, the same columns or name twice
     * @private
     */
    declaredIndexes(constructor, tableName, columns, existing) {
        const declared = Reflect.getMetadata("entity:indexes", constructor) || [];
        const entityName = constructor.name;
        const columnNames = new Set(columns.map((c) => c.name));
        const result = [];
        const key = (index) => `${index.unique ? "U" : "I"}:${index.columns.join(",")}`;
        const seenKeys = new Set(existing.map(key));
        const seenNames = new Set(existing.map((i) => i.name));
        for (const { declaration, unique } of declared) {
            const list = Array.isArray(declaration) ? declaration : declaration === null || declaration === void 0 ? void 0 : declaration.columns;
            const label = `${unique ? "unique index" : "index"} (${(list !== null && list !== void 0 ? list : []).join(", ")})`;
            if (!Array.isArray(list) || list.length === 0) {
                throw new Error(`Entity ${entityName}: ${label} needs at least one column`);
            }
            const seenColumns = new Set();
            for (const column of list) {
                if (!columnNames.has(column))
                    throw new Error(`Entity ${entityName}: ${label}: "${column}" is not a column of the entity`);
                if (seenColumns.has(column))
                    throw new Error(`Entity ${entityName}: ${label} lists "${column}" twice`);
                seenColumns.add(column);
            }
            const name = !Array.isArray(declaration) && declaration.name ? declaration.name : indexName(tableName, list);
            const index = { name, columns: [...list], unique, type: 'BTREE' };
            if (seenKeys.has(key(index)))
                throw new Error(`Entity ${entityName}: ${label} is declared twice`);
            if (seenNames.has(name))
                throw new Error(`Entity ${entityName}: index name "${name}" is used twice`);
            seenKeys.add(key(index));
            seenNames.add(name);
            result.push(index);
        }
        return result;
    }
    /**
     * Get all entity instances from the entity folder
     */
    async getEntities() {
        const entities = [];
        const entityFolder = resolve(process.cwd(), "src", "entity");
        if (!fs.existsSync(entityFolder)) {
            return entities;
        }
        const files = fs.readdirSync(entityFolder)
            .filter((f) => (f.endsWith(".ts") || f.endsWith(".js")) && !f.endsWith("~"));
        for (const file of files) {
            const modulePath = path.join(entityFolder, file);
            try {
                const entityModule = await import(`file://${modulePath}`);
                const className = file.replace(/\.(ts|js)$/, "");
                const EntityClass = entityModule[className];
                if (!EntityClass) {
                    console.warn(`Warning: Class ${className} not exported correctly in ${file}`);
                    continue;
                }
                const instance = new EntityClass();
                entities.push(instance);
            }
            catch (error) {
                console.warn(`Warning: Could not load entity from ${file}:`, error);
            }
        }
        return entities;
    }
}
//# sourceMappingURL=EntitySchemaBuilder.js.map