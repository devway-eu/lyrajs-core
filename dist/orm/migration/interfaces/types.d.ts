/**
 * Core types for the LyraJS Migration System
 */
/**
 * Column definition from database introspection or entity metadata
 */
export interface ColumnDefinition {
    name: string;
    type: string;
    length?: number;
    nullable: boolean;
    default?: any;
    primary: boolean;
    unique: boolean;
    autoIncrement: boolean;
    comment?: string;
    enumValues?: string[];
    /** decimal(p, s) */
    precision?: number;
    scale?: number;
    /** Read from the database (entities don't model them): restated in MODIFY / CHANGE COLUMN */
    unsigned?: boolean;
    charset?: string;
    collation?: string;
    /** ON UPDATE expression (e.g. CURRENT_TIMESTAMP), read from the database */
    onUpdate?: string;
    /** Full column type from the database (information_schema COLUMN_TYPE, e.g. "varchar(255)", "int unsigned") */
    columnType?: string;
}
/**
 * Index definition from database introspection or entity metadata
 */
export interface IndexDefinition {
    name: string;
    columns: string[];
    unique: boolean;
    type: string;
}
/**
 * Foreign key definition from database introspection or entity metadata
 */
export interface ForeignKeyDefinition {
    name: string;
    column: string;
    referencedTable: string;
    referencedColumn: string;
    onUpdate: string;
    onDelete: string;
}
/**
 * Table definition from database introspection or entity metadata
 */
export interface TableDefinition {
    name: string;
    columns: ColumnDefinition[];
    indexes: IndexDefinition[];
    foreignKeys: ForeignKeyDefinition[];
}
/**
 * Schema difference types
 */
export interface TableRename {
    from: string;
    to: string;
}
export interface ColumnRename {
    table: string;
    from: string;
    to: string;
    confidence: number;
    /** The column in the database, and as the entity declares it: CHANGE COLUMN writes the full definition */
    fromDefinition?: ColumnDefinition;
    toDefinition?: ColumnDefinition;
}
/** Why a column change can fail or lose data, and the query that finds the rows in the way (null: no single query) */
export interface NarrowingIssue {
    reason: string;
    query: string | null;
}
export interface ColumnChange {
    table: string;
    column: string;
    changeType: 'TYPE_CHANGE' | 'NULLABLE_CHANGE' | 'DEFAULT_CHANGE' | 'AUTO_INCREMENT_CHANGE';
    from: any;
    to: any;
    /** Full definitions before (database) and after (entity): MODIFY COLUMN and down() use them */
    fromDefinition?: ColumnDefinition;
    toDefinition?: ColumnDefinition;
    /** Narrowing issues of the column's change (the same list on each of its entries); non-empty: destructive */
    narrowing?: NarrowingIssue[];
}
export interface ColumnToAdd {
    table: string;
    column: ColumnDefinition;
}
export interface ColumnToRemove {
    table: string;
    column: string;
}
export interface IndexToAdd {
    table: string;
    index: IndexDefinition;
    /** Index of the same name with another definition, replaced by this one in a single ALTER TABLE */
    replaces?: IndexDefinition;
}
/**
 * Why an index is removed
 * - duplicate: another index with the same columns and uniqueness stays (no uniqueness lost)
 * - not_declared: the entities don't declare it (anymore)
 * - replaced: an index of the same name with another definition takes its place (see IndexToAdd.replaces)
 */
export type IndexRemovalReason = 'duplicate' | 'not_declared' | 'replaced';
export interface IndexToRemove {
    table: string;
    index: string;
    /** Full definition of the removed index (used by down() to restore it) */
    definition?: IndexDefinition;
    reason?: IndexRemovalReason;
    /** True when no remaining unique index enforces the uniqueness this index enforced */
    losesUniqueness?: boolean;
}
export interface ForeignKeyToAdd {
    table: string;
    foreignKey: ForeignKeyDefinition;
}
export interface ForeignKeyToRemove {
    table: string;
    foreignKey: string;
}
/**
 * Complete schema diff result
 */
export interface SchemaDiff {
    tablesToCreate: TableDefinition[];
    tablesToRename: TableRename[];
    tablesToDrop: string[];
    columnsToAdd: ColumnToAdd[];
    columnsToRename: ColumnRename[];
    columnsToModify: ColumnChange[];
    columnsToRemove: ColumnToRemove[];
    indexesToAdd: IndexToAdd[];
    indexesToRemove: IndexToRemove[];
    foreignKeysToAdd: ForeignKeyToAdd[];
    foreignKeysToRemove: ForeignKeyToRemove[];
    /**
     * Foreign keys on changed columns (either side): dropped before MODIFY / CHANGE COLUMN and added back after.
     * `before` is the key as in the database, `after` the same key with renamed columns applied.
     */
    foreignKeysAroundColumnChanges?: {
        table: string;
        before: ForeignKeyDefinition;
        after: ForeignKeyDefinition;
    }[];
    isEmpty(): boolean;
    isDestructive(): boolean;
}
/**
 * Validation result
 */
export interface ValidationResult {
    valid: boolean;
    errors: string[];
    warnings?: string[];
    suggestions?: string[];
    canProceed?: boolean;
    requiresConfirmation?: boolean;
}
/**
 * Migration execution options
 */
export interface MigrateOptions {
    dryRun?: boolean;
    force?: boolean;
    parallel?: boolean;
    online?: boolean;
}
/**
 * Migration generation options
 */
export interface GenerateOptions {
    name?: string;
    useSnapshot?: boolean;
}
/**
 * Checkpoint for rollback
 */
export interface Checkpoint {
    id: string;
    timestamp: number;
}
/**
 * Table information for analysis
 */
export interface TableInfo {
    name: string;
    rowCount: number;
    dataSize: number;
    indexSize: number;
}
/**
 * Migration record from database
 */
export interface MigrationRecord {
    version: string;
    executed_at: Date;
    execution_time: number;
    batch: number;
    squashed: boolean;
    backup_path?: string;
}
