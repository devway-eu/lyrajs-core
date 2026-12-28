const COMPARISONS = {
    $eq: "=",
    $ne: "!=",
    $gt: ">",
    $gte: ">=",
    $lt: "<",
    $lte: "<=",
    $like: "LIKE",
    $notLike: "NOT LIKE"
};
const LIST_OPERATORS = { $in: "IN", $nin: "NOT IN" };
const MATCH_NOTHING = "1 = 0";
const MATCH_ALL = "1 = 1";
const isPlainObject = (value) => typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof Date) &&
    !Buffer.isBuffer(value) &&
    !ArrayBuffer.isView(value);
/**
 * Compiles criteria into an SQL condition with `?` placeholders and its parameters
 * Identifiers go through `quoteIdentifier` (which must refuse anything but a plain identifier).
 * @param criteria - Criteria object
 * @param quoteIdentifier - Validates and quotes a column name
 * @returns The condition (no WHERE keyword, "" for empty criteria) and its parameters, in order
 * @throws {Error} - On unknown operators, operators mixed with plain keys, plain objects / arrays / functions as values
 */
export function compileCriteria(criteria, quoteIdentifier) {
    const parts = compileGroup(criteria, quoteIdentifier);
    return {
        sql: parts.map((p) => p.sql).join(" AND "),
        params: parts.flatMap((p) => p.params)
    };
}
/** Conditions of one criteria object (to be AND-joined) */
function compileGroup(criteria, quote) {
    if (!isPlainObject(criteria)) {
        throw new Error("Criteria must be an object");
    }
    const parts = [];
    for (const [key, value] of Object.entries(criteria)) {
        if (key === "$or" || key === "$and") {
            parts.push(compileLogical(key, value, quote));
        }
        else if (key.startsWith("$")) {
            throw new Error(`Unknown operator "${key}" in criteria`);
        }
        else {
            parts.push(compileColumn(key, value, quote));
        }
    }
    return parts;
}
/** $or / $and: an array of criteria objects */
function compileLogical(key, value, quote) {
    if (!Array.isArray(value)) {
        throw new Error(`${key} expects an array of criteria objects`);
    }
    if (value.length === 0) {
        return { sql: key === "$or" ? MATCH_NOTHING : MATCH_ALL, params: [] };
    }
    const branches = value.map((item) => {
        if (!isPlainObject(item))
            throw new Error(`${key} expects an array of criteria objects`);
        const parts = compileGroup(item, quote);
        if (parts.length === 0)
            return { sql: MATCH_ALL, params: [] };
        if (parts.length === 1)
            return parts[0];
        return { sql: `(${parts.map((p) => p.sql).join(" AND ")})`, params: parts.flatMap((p) => p.params) };
    });
    const joiner = key === "$or" ? " OR " : " AND ";
    return { sql: `(${branches.map((b) => b.sql).join(joiner)})`, params: branches.flatMap((b) => b.params) };
}
/** One column: a plain value or an operator object */
function compileColumn(column, value, quote) {
    const quoted = quote(column);
    // A missing value matches nothing (see Criteria: never IS NULL)
    if (value === null || value === undefined)
        return { sql: MATCH_NOTHING, params: [] };
    if (typeof value === "function") {
        throw new Error(`Criteria value for "${column}" is a function`);
    }
    if (Array.isArray(value)) {
        throw new Error(`Criteria value for "${column}" is an array: use { $in: [...] }`);
    }
    if (!isPlainObject(value)) {
        return { sql: `${quoted} = ?`, params: [value] };
    }
    const keys = Object.keys(value);
    const operatorKeys = keys.filter((k) => k.startsWith("$"));
    if (keys.length === 0 || operatorKeys.length === 0) {
        throw new Error(`Criteria value for "${column}" is a plain object: use an operator ({ $eq: ... }, with JSON.stringify for a JSON value)`);
    }
    if (operatorKeys.length !== keys.length) {
        throw new Error(`Criteria value for "${column}" mixes operators and plain keys`);
    }
    const parts = operatorKeys.map((op) => compileOperator(quoted, column, op, value[op]));
    if (parts.length === 1)
        return parts[0];
    return { sql: `(${parts.map((p) => p.sql).join(" AND ")})`, params: parts.flatMap((p) => p.params) };
}
function compileOperator(quoted, column, op, operand) {
    if (op in LIST_OPERATORS) {
        if (operand === null || operand === undefined)
            return { sql: MATCH_NOTHING, params: [] };
        if (!Array.isArray(operand))
            throw new Error(`${op} expects an array (column "${column}")`);
        if (operand.length === 0)
            return { sql: op === "$in" ? MATCH_NOTHING : MATCH_ALL, params: [] };
        return { sql: `${quoted} ${LIST_OPERATORS[op]} (?)`, params: [operand] };
    }
    if (op in COMPARISONS) {
        if (operand === undefined)
            return { sql: MATCH_NOTHING, params: [] };
        if (operand === null) {
            if (op === "$eq")
                return { sql: `${quoted} IS NULL`, params: [] };
            if (op === "$ne")
                return { sql: `${quoted} IS NOT NULL`, params: [] };
            return { sql: MATCH_NOTHING, params: [] };
        }
        if (typeof operand === "function" || Array.isArray(operand) || isPlainObject(operand)) {
            throw new Error(`${op} expects a single value (column "${column}")`);
        }
        return { sql: `${quoted} ${COMPARISONS[op]} ?`, params: [operand] };
    }
    throw new Error(`Unknown operator "${op}" in criteria (column "${column}")`);
}
//# sourceMappingURL=Criteria.js.map