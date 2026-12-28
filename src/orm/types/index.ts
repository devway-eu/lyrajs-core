import { StdNativeType } from "@/core/types"

export type SqlValueType =
  // NUMBERS
  | "TINYINT"
  | "tinyint"
  | "SMALLINT"
  | "smallint"
  | "MEDIUMINT"
  | "mediumint"
  | "INT"
  | "int"
  | "INTEGER"
  | "integer"
  | "BIGINT"
  | "bigint"
  | "BOOL"
  | "bool"
  | "FLOAT"
  | "float"
  | "DOUBLE"
  | "double"
  | "DECIMAL"
  | "decimal"
  // STRINGS
  | "CHAR"
  | "char"
  | "VARCHAR"
  | "varchar"
  | "TINYTEXT"
  | "tinytext"
  | "TEXT"
  | "text"
  | "MEDIUMTEXT"
  | "mediumtext"
  | "LONGTEXT"
  | "longtext"
  | "json"
  | "JSON"
  | "TINYBLOB"
  | "tinyblob"
  | "BLOB"
  | "blob"
  | "MEDIUMBLOB"
  | "mediumblob"
  | "LONGBLOB"
  | "longblob"
  // DATES
  | "DATE"
  | "date"
  | "TIME"
  | "time"
  | "YEAR"
  | "year"
  | "DATETIME"
  | "datetime"
  | "TIMESTAMP"
  | "timestamp"
  // DATES
  | "ENUM"
  | "enum"
  // RELATION
  | "RELATION"
  | "relation"

export type ConstraintType =
  | "CASCADE"
  | "cascade"
  | "SET NULL"
  | "set null"
  | "NO ACTION"
  | "no action"
  | "RESTRICT"
  | "restrict"
  | "SET DEFAULT"
  | "set default"

export type RelationMetadata = {
  [propertyName: string]: {
    type: "oneToMany" | "manyToMany" | "manyToOne"
    relatedEntity: string
    foreignKey: string
    // For Many-to-Many only
    junctionEntity?: string
    junctionForeignKey?: string
    targetForeignKey?: string
  }
}

export type ColumnType = {
  name?: string
  type: SqlValueType
  size?: string | number
  nullable?: boolean
  unique?: boolean
  pk?: boolean
  fk?: boolean
  references?: string
  onDelete?: ConstraintType
  onUpdate?: ConstraintType
  default?: StdNativeType
  /**
   * Primary key strategy (on the pk column): "increment" (integer keys by default, AUTO_INCREMENT), "uuid" (a UUID
   * generated on insert; a char / varchar column of 36+ characters) or false (assigned by the app; non-integer keys by
   * default). Decides what save() does (see Repository.save).
   */
  generated?: "increment" | "uuid" | false
  enumValues?: string[]  // For ENUM type: array of allowed values (e.g., ["ACTIVE", "INACTIVE", "PENDING"])
  // Inverse relation metadata (for one-to-many/many-to-many)
  inverseRelation?: {
    propertyName: string  // Name of the array property (e.g., "posts" or "tags")
    relatedEntity: string // Name of the related entity (e.g., "Post" or "Tag")
    // Many-to-Many metadata (if applicable)
    manyToMany?: {
      junctionEntity: string      // Junction table entity name (e.g., "PostTag")
      junctionForeignKey: string  // FK in junction table pointing to this entity (e.g., "tag_id")
      targetForeignKey: string    // FK in junction table pointing to target entity (e.g., "post_id")
    }
  }
}
