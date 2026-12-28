import { StdArray } from "../types/index.js";
/**
 * Operators accepted on one column in repository criteria (`findBy`, `findOneBy`, `count`)
 * Several operators on one column are AND-joined: `{ score: { $gte: 1, $lt: 10 } }`.
 * - `$eq: null` → `IS NULL`, `$ne: null` → `IS NOT NULL` (explicit null only, see Criteria)
 * - `$in: []` matches nothing, `$nin: []` filters nothing
 * - any operator given `undefined`, and any other operator given `null`, matches nothing (`1 = 0`)
 */
export type CriteriaOperators<V> = {
    $eq?: V | null;
    $ne?: V | null;
    $gt?: V;
    $gte?: V;
    $lt?: V;
    $lte?: V;
    $like?: string;
    $notLike?: string;
    $in?: readonly V[];
    $nin?: readonly V[];
};
/**
 * Criteria for repository queries (`findBy`, `findOneBy`, `count`)
 * Keys are AND-joined. A value is either a plain value (equality) or an operator object; `$or` / `$and` take
 * arrays of criteria and can be nested.
 *
 * **A plain `null` or `undefined` value matches nothing** (`1 = 0`), it is NOT `IS NULL`. The framework can't tell
 * a written `null` from a variable that happens to be missing at runtime (a key absent from a token, an empty form
 * field...). If a missing value meant `IS NULL`, `findOneBy({ token: decoded.sessionId })` with no `sessionId`
 * would match every row whose `token` is NULL: an authentication bypass hidden in normal-looking code. A missing
 * value must never widen a query. To ask for NULL, say so: `{ deleted_at: { $eq: null } }` (`IS NULL`),
 * `{ deleted_at: { $ne: null } }` (`IS NOT NULL`).
 *
 * Refused with an error (before any query): unknown `$` operators, operators mixed with plain keys, plain objects
 * or arrays as values (use `$in`, or `$eq` with `JSON.stringify` for a JSON value), functions.
 * @example
 * await postRepository.findBy({
 *   deleted_at: { $eq: null },
 *   id: { $in: ids },
 *   $or: [{ owner: userId }, { visibility: "public" }]
 * })
 */
export type Criteria<T> = {
    [K in keyof T]?: T[K] | null | undefined | CriteriaOperators<T[K]>;
} & {
    $or?: Criteria<T>[];
    $and?: Criteria<T>[];
};
type Compiled = {
    sql: string;
    params: StdArray;
};
/**
 * Compiles criteria into an SQL condition with `?` placeholders and its parameters
 * Identifiers go through `quoteIdentifier` (which must refuse anything but a plain identifier).
 * @param criteria - Criteria object
 * @param quoteIdentifier - Validates and quotes a column name
 * @returns The condition (no WHERE keyword, "" for empty criteria) and its parameters, in order
 * @throws {Error} - On unknown operators, operators mixed with plain keys, plain objects / arrays / functions as values
 */
export declare function compileCriteria(criteria: object, quoteIdentifier: (name: string) => string): Compiled;
export {};
