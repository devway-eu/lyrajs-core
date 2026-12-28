import { SchemaDiffResult } from '../interfaces/DatabaseSchema.js';
import { RenameDetector } from '../detector/RenameDetector.js';
import { compareColumns, narrowingIssues, sqlType } from './columnDefinition.js';
/**
 * SchemaDiffer
 * Compares two database schemas and generates a diff
 * Detects table/column additions, modifications, and removals
 */
export class SchemaDiffer {
    constructor() {
        this.renameDetector = new RenameDetector();
    }
    /**
     * Compare current and desired schemas
     * @param options.rejectedColumnRenames - Renames the developer rejected ("table.from>to"): a drop + add instead
     */
    diff(current, desired, options = {}) {
        var _a;
        const rejected = new Set((_a = options.rejectedColumnRenames) !== null && _a !== void 0 ? _a : []);
        const result = new SchemaDiffResult();
        // Tables
        result.tablesToCreate = this.findNewTables(current, desired);
        result.tablesToDrop = this.findRemovedTables(current, desired);
        result.tablesToRename = this.detectTableRenames(current, desired);
        // Columns (only for existing tables)
        const commonTables = this.getCommonTables(current, desired);
        for (const tableName of commonTables) {
            const currentTable = current.getTable(tableName);
            const desiredTable = desired.getTable(tableName);
            // Get columns to add and remove
            const columnsToAdd = this.findNewColumns(currentTable, desiredTable);
            const columnsToRemove = this.findRemovedColumns(currentTable, desiredTable);
            // Detect potential column renames
            const removedColumnDefs = columnsToRemove
                .map(colName => currentTable.columns.find(c => c.name === colName))
                .filter(col => col !== undefined);
            const columnRenames = this.renameDetector
                .detectColumnRenames(tableName, removedColumnDefs, columnsToAdd)
                .filter(r => !rejected.has(`${r.table}.${r.from}>${r.to}`));
            // Full definitions on each rename: CHANGE COLUMN restates the whole column
            for (const rename of columnRenames) {
                rename.fromDefinition = currentTable.columns.find(c => c.name === rename.from);
                rename.toDefinition = desiredTable.columns.find(c => c.name === rename.to);
            }
            result.columnsToRename.push(...columnRenames);
            // Indexes and foreign keys follow a rename (CHANGE COLUMN updates them): compare with the renamed columns
            const renamedCurrent = this.applyColumnRenames(currentTable, columnRenames);
            // Filter out detected renames from additions and removals
            const renamedFrom = new Set(columnRenames.map(r => r.from));
            const renamedTo = new Set(columnRenames.map(r => r.to));
            const actualColumnsToAdd = columnsToAdd.filter(col => !renamedTo.has(col.name));
            const actualColumnsToRemove = columnsToRemove.filter(colName => !renamedFrom.has(colName));
            // Column additions (excluding renamed columns)
            result.columnsToAdd.push(...actualColumnsToAdd.map(col => ({
                table: tableName,
                column: col
            })));
            // Column removals (excluding renamed columns)
            result.columnsToRemove.push(...actualColumnsToRemove.map(colName => ({
                table: tableName,
                column: colName
            })));
            // Column modifications
            const columnsToModify = this.findModifiedColumns(currentTable, desiredTable);
            result.columnsToModify.push(...columnsToModify.map(change => ({
                table: tableName,
                ...change
            })));
            // Indexes (compared by definition: columns + uniqueness, then by name)
            const indexChanges = this.diffIndexes(tableName, renamedCurrent, desiredTable);
            result.indexesToAdd.push(...indexChanges.toAdd);
            result.indexesToRemove.push(...indexChanges.toRemove);
            // Foreign keys (compared by definition, after renames)
            const foreignKeysToAdd = this.findNewForeignKeys(renamedCurrent, desiredTable);
            result.foreignKeysToAdd.push(...foreignKeysToAdd.map(fk => ({
                table: tableName,
                foreignKey: fk
            })));
            const foreignKeysToRemove = this.findRemovedForeignKeys(renamedCurrent, desiredTable);
            result.foreignKeysToRemove.push(...foreignKeysToRemove.map(fkName => ({
                table: tableName,
                foreignKey: fkName
            })));
        }
        this.checkReferencedTypeChanges(current, desired, result);
        result.foreignKeysAroundColumnChanges = this.foreignKeysAround(current, result);
        return result;
    }
    /**
     * Foreign keys of the database on a modified column, or on a renamed column whose type changes, on either side
     * (referencing or referenced): MySQL refuses to change a column a foreign key relies on. Keys the diff drops anyway
     * are left out.
     */
    foreignKeysAround(current, result) {
        var _a, _b;
        const touched = new Set();
        for (const change of result.columnsToModify)
            touched.add(`${change.table}.${change.column}`);
        const renames = result.columnsToRename;
        for (const rename of renames) {
            if (rename.fromDefinition && rename.toDefinition && compareColumns(rename.fromDefinition, rename.toDefinition).type) {
                touched.add(`${rename.table}.${rename.from}`);
            }
        }
        if (touched.size === 0)
            return [];
        const dropped = new Set(result.foreignKeysToRemove.map(r => `${r.table}.${r.foreignKey}`));
        const renamedTo = new Map(renames.map(r => [`${r.table}.${r.from}`, r.to]));
        const around = [];
        for (const table of current.getTables()) {
            for (const fk of table.foreignKeys) {
                if (dropped.has(`${table.name}.${fk.name}`))
                    continue;
                const own = `${table.name}.${fk.column}`;
                const referenced = `${fk.referencedTable}.${fk.referencedColumn}`;
                if (!touched.has(own) && !touched.has(referenced))
                    continue;
                around.push({
                    table: table.name,
                    before: fk,
                    after: {
                        ...fk,
                        column: (_a = renamedTo.get(own)) !== null && _a !== void 0 ? _a : fk.column,
                        referencedColumn: (_b = renamedTo.get(referenced)) !== null && _b !== void 0 ? _b : fk.referencedColumn
                    }
                });
            }
        }
        return around;
    }
    /**
     * The table with renamed columns applied to its indexes and foreign keys (CHANGE COLUMN updates them)
     */
    applyColumnRenames(table, renames) {
        if (renames.length === 0)
            return table;
        const renamed = new Map(renames.map(r => [r.from.toLowerCase(), r.to]));
        const rename = (name) => { var _a; return (_a = renamed.get(String(name).toLowerCase())) !== null && _a !== void 0 ? _a : name; };
        return {
            ...table,
            indexes: table.indexes.map(i => ({ ...i, columns: i.columns.map(rename) })),
            foreignKeys: table.foreignKeys.map(fk => ({ ...fk, column: rename(fk.column) }))
        };
    }
    /**
     * A referenced column (user.id) changing type must change with every column referencing it, or the foreign keys
     * can't be added back: refused, listing each referencing column and the type it should take
     * @throws {Error} - When a referenced column changes type and a referencing column wouldn't match
     */
    checkReferencedTypeChanges(current, desired, result) {
        const typeChanges = result.columnsToModify.filter(c => c.changeType === 'TYPE_CHANGE');
        for (const change of typeChanges) {
            const target = change.toDefinition;
            if (!target)
                continue;
            const expected = sqlType(target);
            const mismatched = [];
            for (const table of desired.getTables()) {
                for (const fk of table.foreignKeys) {
                    if (fk.referencedTable !== change.table || fk.referencedColumn !== change.column)
                        continue;
                    const referencing = table.columns.find(c => c.name === fk.column);
                    if (!referencing)
                        continue;
                    const actual = sqlType(referencing);
                    if (actual !== expected)
                        mismatched.push(`${table.name}.${fk.column} (${actual}) should be ${expected}`);
                }
            }
            if (mismatched.length > 0) {
                const before = change.fromDefinition ? sqlType(change.fromDefinition) : '?';
                throw new Error(`Column ${change.table}.${change.column} changes type (${before} to ${expected}), but foreign keys reference it: ` +
                    `${mismatched.join(', ')}. Change them in the entities, in the same migration.`);
            }
        }
        void current;
    }
    /**
     * Find tables that exist in desired but not in current
     */
    findNewTables(current, desired) {
        const currentNames = new Set(current.getTableNames());
        return desired.getTables().filter(t => !currentNames.has(t.name));
    }
    /**
     * Find tables that exist in current but not in desired
     */
    findRemovedTables(current, desired) {
        const desiredNames = new Set(desired.getTableNames());
        return current.getTableNames()
            .filter(name => name != null && name !== '') // Filter out undefined/empty names
            .filter(name => !desiredNames.has(name));
    }
    /**
     * Detect potential table renames using similarity
     */
    detectTableRenames(current, desired) {
        const removedTables = this.findNewTables(desired, current); // Tables in current but not desired
        const addedTables = this.findNewTables(current, desired); // Tables in desired but not current
        return this.renameDetector.detectTableRenames(removedTables, addedTables);
    }
    /**
     * Get tables that exist in both schemas
     */
    getCommonTables(current, desired) {
        const currentNames = new Set(current.getTableNames());
        return desired.getTableNames().filter(name => currentNames.has(name));
    }
    /**
     * Find new columns in a table
     */
    findNewColumns(currentTable, desiredTable) {
        const currentColNames = new Set(currentTable.columns.map(c => c.name));
        return desiredTable.columns.filter(c => !currentColNames.has(c.name));
    }
    /**
     * Find removed columns from a table
     */
    findRemovedColumns(currentTable, desiredTable) {
        const desiredColNames = new Set(desiredTable.columns.map(c => c.name));
        return currentTable.columns
            .filter(c => !desiredColNames.has(c.name))
            .map(c => c.name);
    }
    /**
     * Find modified columns: the database's column and the entity's compared as canonical definitions (display widths,
     * TEXT lengths, tinyint(1) booleans, MariaDB's JSON, defaults in MySQL's / MariaDB's forms are not changes). Each
     * change carries both full definitions and the column's narrowing issues.
     */
    findModifiedColumns(currentTable, desiredTable) {
        const changes = [];
        for (const desiredCol of desiredTable.columns) {
            const currentCol = currentTable.columns.find(c => c.name === desiredCol.name);
            if (!currentCol)
                continue;
            const differences = compareColumns(currentCol, desiredCol);
            if (!differences.type && !differences.nullable && !differences.default && !differences.autoIncrement)
                continue;
            const shared = {
                column: desiredCol.name,
                fromDefinition: currentCol,
                toDefinition: desiredCol,
                narrowing: narrowingIssues(currentTable.name, currentCol, desiredCol)
            };
            if (differences.type) {
                // from / to in the format of before (type(length)); the summary shows the SQL types
                const label = (c) => `${c.type}${c.length ? `(${c.length})` : ''}`;
                changes.push({ ...shared, changeType: 'TYPE_CHANGE', from: label(currentCol), to: label(desiredCol) });
            }
            if (differences.nullable) {
                changes.push({ ...shared, changeType: 'NULLABLE_CHANGE', from: currentCol.nullable, to: desiredCol.nullable });
            }
            if (differences.default) {
                changes.push({ ...shared, changeType: 'DEFAULT_CHANGE', from: currentCol.default, to: desiredCol.default });
            }
            if (differences.autoIncrement) {
                changes.push({ ...shared, changeType: 'AUTO_INCREMENT_CHANGE', from: currentCol.autoIncrement, to: desiredCol.autoIncrement });
            }
        }
        return changes;
    }
    /**
     * Compares the indexes of a table
     * An index of the database satisfies a declared one when it has the same columns (same order, names compared
     * case-insensitively) and the same uniqueness, whatever its name: an index named after its column by an inline
     * UNIQUE (older generators) counts as idx_<table>_<column>. Matching:
     * 1. same name and same definition: nothing to do
     * 2. same definition, another name: nothing to do (no rename)
     * 3. same name, another definition: replaced (DROP + ADD in one ALTER TABLE)
     * 4. otherwise: added
     * The database indexes left over are removed: as "duplicate" when a kept index has the same definition (no
     * uniqueness lost, and at least one index of each identical group always stays), else as "not_declared".
     */
    diffIndexes(tableName, currentTable, desiredTable) {
        var _a;
        const toAdd = [];
        const toRemove = [];
        const current = currentTable.indexes.filter(i => i.name != null && i.name !== '');
        const desired = desiredTable.indexes;
        const claimed = new Set();
        const sameName = (a, b) => a.toLowerCase() === b.toLowerCase();
        const isDesiredName = (name) => desired.some(d => sameName(d.name, name));
        // 1. Same name, same definition
        const pending = [];
        for (const d of desired) {
            const match = current.find(c => !claimed.has(c) && sameName(c.name, d.name) && this.indexKey(c) === this.indexKey(d));
            if (match)
                claimed.add(match);
            else
                pending.push(d);
        }
        // 2. Same definition under another (undeclared) name, 3. same name with another definition, 4. new
        for (const d of pending) {
            const equivalent = current.find(c => !claimed.has(c) && !isDesiredName(c.name) && this.indexKey(c) === this.indexKey(d));
            if (equivalent) {
                claimed.add(equivalent);
                continue;
            }
            const sameNamed = current.find(c => !claimed.has(c) && sameName(c.name, d.name));
            if (sameNamed) {
                claimed.add(sameNamed);
                toAdd.push({ table: tableName, index: d, replaces: sameNamed });
                toRemove.push({ table: tableName, index: sameNamed.name, definition: sameNamed, reason: 'replaced' });
                continue;
            }
            toAdd.push({ table: tableName, index: d });
        }
        // Leftovers: duplicates of a kept index, or indexes the entities don't declare
        const keptKeys = new Set([...claimed].map(c => this.indexKey(c)));
        for (const c of current) {
            if (claimed.has(c))
                continue;
            if (keptKeys.has(this.indexKey(c))) {
                toRemove.push({ table: tableName, index: c.name, definition: c, reason: 'duplicate', losesUniqueness: false });
            }
            else {
                toRemove.push({ table: tableName, index: c.name, definition: c, reason: 'not_declared' });
            }
        }
        // Uniqueness check, once the final set of unique indexes is known
        const finalUniques = [
            ...[...claimed].filter(c => c.unique && !toRemove.some(r => r.definition === c)),
            ...toAdd.map(a => a.index).filter(i => i.unique)
        ];
        for (const removal of toRemove) {
            if (removal.reason === 'duplicate')
                continue;
            removal.losesUniqueness = !!((_a = removal.definition) === null || _a === void 0 ? void 0 : _a.unique) && !this.isUniquenessKept(removal.definition, finalUniques);
        }
        return { toAdd, toRemove };
    }
    /**
     * Identity of an index for comparison: uniqueness + ordered column names (case-insensitive)
     */
    indexKey(index) {
        return `${index.unique ? 'U' : 'I'}:${index.columns.map(c => String(c).toLowerCase()).join(',')}`;
    }
    /**
     * A unique index on columns S stays enforced when some remaining unique index covers a subset of S
     * (unique on (a) implies unique on (a, b))
     */
    isUniquenessKept(removed, remainingUniques) {
        const removedColumns = new Set(removed.columns.map(c => String(c).toLowerCase()));
        return remainingUniques.some(u => u.columns.length > 0 && u.columns.every(c => removedColumns.has(String(c).toLowerCase())));
    }
    /**
     * Find new foreign keys
     */
    /** Identity of a foreign key: column, referenced table and column, rules (names ignored, like indexes) */
    foreignKeyKey(fk) {
        return [
            String(fk.column).toLowerCase(),
            String(fk.referencedTable).toLowerCase(),
            String(fk.referencedColumn).toLowerCase(),
            String(fk.onUpdate || 'RESTRICT').toUpperCase(),
            String(fk.onDelete || 'RESTRICT').toUpperCase()
        ].join('|');
    }
    /**
     * Find new foreign keys: declared ones no foreign key of the database matches by definition
     */
    findNewForeignKeys(currentTable, desiredTable) {
        const currentKeys = new Set(currentTable.foreignKeys.map(fk => this.foreignKeyKey(fk)));
        return desiredTable.foreignKeys.filter(fk => !currentKeys.has(this.foreignKeyKey(fk)));
    }
    /**
     * Find removed foreign keys: the database's foreign keys no declared one matches by definition
     */
    findRemovedForeignKeys(currentTable, desiredTable) {
        const desiredKeys = new Set(desiredTable.foreignKeys.map(fk => this.foreignKeyKey(fk)));
        return currentTable.foreignKeys
            .filter(fk => fk.name != null && fk.name !== '') // Filter out undefined/null/empty names
            .filter(fk => !desiredKeys.has(this.foreignKeyKey(fk)))
            .map(fk => fk.name);
    }
    /**
     * Normalize type names for comparison
     * Maps various type names to their canonical form
     */
    normalizeType(type) {
        const normalized = type.toLowerCase().trim();
        // Comprehensive type mapping for MySQL types
        const typeMap = {
            // Integer types
            'int': 'int',
            'integer': 'int',
            'tinyint': 'tinyint',
            'smallint': 'smallint',
            'mediumint': 'mediumint',
            'bigint': 'bigint',
            // Boolean
            'bool': 'tinyint',
            'boolean': 'tinyint',
            // String types
            'varchar': 'varchar',
            'char': 'char',
            'text': 'text',
            'tinytext': 'tinytext',
            'mediumtext': 'mediumtext',
            'longtext': 'longtext',
            // Decimal types
            'float': 'float',
            'double': 'double',
            'decimal': 'decimal',
            // Date/Time types
            'date': 'date',
            'time': 'time',
            'datetime': 'datetime',
            'timestamp': 'timestamp',
            'year': 'year',
            // Binary types
            'blob': 'blob',
            'tinyblob': 'tinyblob',
            'mediumblob': 'mediumblob',
            'longblob': 'longblob',
            // JSON
            'json': 'json',
            // Enum
            'enum': 'enum'
        };
        return typeMap[normalized] || normalized;
    }
    /**
     * Calculate Levenshtein distance for similarity detection
     */
    calculateSimilarity(str1, str2) {
        const matrix = [];
        for (let i = 0; i <= str1.length; i++) {
            matrix[i] = [i];
        }
        for (let j = 0; j <= str2.length; j++) {
            matrix[0][j] = j;
        }
        for (let i = 1; i <= str1.length; i++) {
            for (let j = 1; j <= str2.length; j++) {
                if (str1[i - 1] === str2[j - 1]) {
                    matrix[i][j] = matrix[i - 1][j - 1];
                }
                else {
                    matrix[i][j] = Math.min(matrix[i - 1][j - 1] + 1, matrix[i][j - 1] + 1, matrix[i - 1][j] + 1);
                }
            }
        }
        const maxLen = Math.max(str1.length, str2.length);
        return maxLen === 0 ? 1 : 1 - matrix[str1.length][str2.length] / maxLen;
    }
}
//# sourceMappingURL=SchemaDiffer.js.map