import { StdNativeType } from "../../types/index.js";
export type SqlValueType = "TINYINT" | "tinyint" | "SMALLINT" | "smallint" | "MEDIUMINT" | "mediumint" | "INT" | "int" | "INTEGER" | "integer" | "BIGINT" | "bigint" | "BOOL" | "bool" | "FLOAT" | "float" | "DOUBLE" | "double" | "DECIMAL" | "decimal" | "CHAR" | "char" | "VARCHAR" | "varchar" | "TINYTEXT" | "tinytext" | "TEXT" | "text" | "MEDIUMTEXT" | "mediumtext" | "LONGTEXT" | "longtext" | "json" | "JSON" | "TINYBLOB" | "tinyblob" | "BLOB" | "blob" | "MEDIUMBLOB" | "mediumblob" | "LONGBLOB" | "longblob" | "DATE" | "date" | "TIME" | "time" | "YEAR" | "year" | "DATETIME" | "datetime" | "TIMESTAMP" | "timestamp" | "ENUM" | "enum" | "RELATION" | "relation";
export type ConstraintType = "CASCADE" | "cascade" | "SET NULL" | "set null" | "NO ACTION" | "no action" | "RESTRICT" | "restrict" | "SET DEFAULT" | "set default";
export type RelationMetadata = {
    [propertyName: string]: {
        type: "oneToMany" | "manyToMany" | "manyToOne";
        relatedEntity: string;
        foreignKey: string;
        junctionEntity?: string;
        junctionForeignKey?: string;
        targetForeignKey?: string;
    };
};
export type ColumnType = {
    name?: string;
    type: SqlValueType;
    size?: string | number;
    nullable?: boolean;
    unique?: boolean;
    pk?: boolean;
    fk?: boolean;
    references?: string;
    onDelete?: ConstraintType;
    onUpdate?: ConstraintType;
    default?: StdNativeType;
    /**
     * Primary key strategy (on the pk column): "increment" (integer keys by default, AUTO_INCREMENT), "uuid" (a UUID
     * generated on insert; a char / varchar column of 36+ characters) or false (assigned by the app; non-integer keys by
     * default). Decides what save() does (see Repository.save).
     */
    generated?: "increment" | "uuid" | false;
    enumValues?: string[];
    inverseRelation?: {
        propertyName: string;
        relatedEntity: string;
        manyToMany?: {
            junctionEntity: string;
            junctionForeignKey: string;
            targetForeignKey: string;
        };
    };
};
