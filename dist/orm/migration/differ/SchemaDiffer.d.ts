import { DatabaseSchema } from '../interfaces/DatabaseSchema.js';
import { SchemaDiff } from '../interfaces/types.js';
/**
 * SchemaDiffer
 * Compares two database schemas and generates a diff
 * Detects table/column additions, modifications, and removals
 */
export declare class SchemaDiffer {
    private renameDetector;
    constructor();
    /**
     * Compare current and desired schemas
     * @param options.rejectedColumnRenames - Renames the developer rejected ("table.from>to"): a drop + add instead
     */
    diff(current: DatabaseSchema, desired: DatabaseSchema, options?: {
        rejectedColumnRenames?: string[];
    }): SchemaDiff;
    /**
     * Foreign keys of the database on a modified column, or on a renamed column whose type changes, on either side
     * (referencing or referenced): MySQL refuses to change a column a foreign key relies on. Keys the diff drops anyway
     * are left out.
     */
    private foreignKeysAround;
    /**
     * The table with renamed columns applied to its indexes and foreign keys (CHANGE COLUMN updates them)
     */
    private applyColumnRenames;
    /**
     * A referenced column (user.id) changing type must change with every column referencing it, or the foreign keys
     * can't be added back: refused, listing each referencing column and the type it should take
     * @throws {Error} - When a referenced column changes type and a referencing column wouldn't match
     */
    private checkReferencedTypeChanges;
    /**
     * Find tables that exist in desired but not in current
     */
    private findNewTables;
    /**
     * Find tables that exist in current but not in desired
     */
    private findRemovedTables;
    /**
     * Detect potential table renames using similarity
     */
    private detectTableRenames;
    /**
     * Get tables that exist in both schemas
     */
    private getCommonTables;
    /**
     * Find new columns in a table
     */
    private findNewColumns;
    /**
     * Find removed columns from a table
     */
    private findRemovedColumns;
    /**
     * Find modified columns: the database's column and the entity's compared as canonical definitions (display widths,
     * TEXT lengths, tinyint(1) booleans, MariaDB's JSON, defaults in MySQL's / MariaDB's forms are not changes). Each
     * change carries both full definitions and the column's narrowing issues.
     */
    private findModifiedColumns;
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
    private diffIndexes;
    /**
     * Identity of an index for comparison: uniqueness + ordered column names (case-insensitive)
     */
    private indexKey;
    /**
     * A unique index on columns S stays enforced when some remaining unique index covers a subset of S
     * (unique on (a) implies unique on (a, b))
     */
    private isUniquenessKept;
    /**
     * Find new foreign keys
     */
    /** Identity of a foreign key: column, referenced table and column, rules (names ignored, like indexes) */
    private foreignKeyKey;
    /**
     * Find new foreign keys: declared ones no foreign key of the database matches by definition
     */
    private findNewForeignKeys;
    /**
     * Find removed foreign keys: the database's foreign keys no declared one matches by definition
     */
    private findRemovedForeignKeys;
    /**
     * Normalize type names for comparison
     * Maps various type names to their canonical form
     */
    private normalizeType;
    /**
     * Calculate Levenshtein distance for similarity detection
     */
    private calculateSimilarity;
}
