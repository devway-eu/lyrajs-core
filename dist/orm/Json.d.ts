/**
 * Any value JSON can hold
 */
export type JsonValue = string | number | boolean | null | JsonValue[] | {
    [key: string]: JsonValue;
};
/**
 * Type of a `@Column({ type: "json" })` property: the value itself, never a JSON string
 * `save()` encodes it (`JSON.stringify`), and repositories answer it decoded, on MySQL (native JSON) and on
 * MariaDB (JSON stored as text, parsed from the entity's column type). Don't `JSON.stringify` it yourself: a string
 * is stored as a JSON string (double encoding, warned once per column).
 * Rows from raw queries or a QueryBuilder without an entity are not decoded: type them with `fetch<T>()`.
 * @template T - Shape of the value (default: any JSON value)
 * @example
 * @Column({ type: "json", nullable: true })
 * settings: Json<{ format: "pdf" | "epub" }> | null = null
 */
export type Json<T = JsonValue> = T;
