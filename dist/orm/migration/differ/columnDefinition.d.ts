import type { ColumnDefinition, NarrowingIssue } from "../interfaces/types.js";
type Canonical = {
    base: string;
    family: string;
    length?: number;
    precision?: number;
    scale?: number;
    enumValues?: string[];
    nullable: boolean;
    default: string | null;
    autoIncrement: boolean;
};
/** Base type: bool for BOOL / tinyint(1), int for INTEGER, bigint for relations, lowercase */
export declare function baseType(column: ColumnDefinition): string;
/** A column as comparable values */
export declare function canonicalColumn(column: ColumnDefinition): Canonical;
export type ColumnDifferences = {
    type: boolean;
    nullable: boolean;
    default: boolean;
    autoIncrement: boolean;
};
/** What differs between the database's column and the entity's */
export declare function compareColumns(current: ColumnDefinition, desired: ColumnDefinition): ColumnDifferences;
/** Type as SQL, from a canonical type (and the database's UNSIGNED when kept) */
export declare function sqlType(column: ColumnDefinition): string;
/**
 * Full SQL definition of a column (no name), as MODIFY / CHANGE COLUMN need it (MySQL drops what isn't restated)
 * The type, nullability, default and AUTO_INCREMENT come from `column`; UNSIGNED, charset, collation, ON UPDATE and
 * the comment, which entities don't model, come from `kept` (the database's column).
 * @throws {Error} - On an invalid default (see formatColumnDefault)
 */
export declare function sqlDefinition(column: ColumnDefinition, kept: ColumnDefinition | undefined, context: {
    table: string;
    serverVersion?: string;
}): string;
/**
 * Narrowing issues of a column change (data that can fail the migration or be lost), each with the query that finds
 * the rows in the way (null: a conversion no single query can check)
 */
export declare function narrowingIssues(table: string, current: ColumnDefinition, desired: ColumnDefinition): NarrowingIssue[];
export {};
