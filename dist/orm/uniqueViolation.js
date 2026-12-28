/**
 * Tells whether an error is a unique index violation (MySQL / MariaDB `ER_DUP_ENTRY`, errno 1062), optionally of one
 * index. The driver's error is thrown unchanged by repositories: catch it and answer what fits (a ConflictException,
 * the existing row...).
 * @param {unknown} error - Caught error
 * @param {string} [indexName] - Index name (e.g. "idx_contact_requester_addressee"); left out: any unique index
 * @returns {boolean} - True for a duplicate-key error (of that index)
 * @example
 * try {
 *   await this.contactRepository.save({ requester, addressee })
 * } catch (error) {
 *   if (isUniqueViolation(error, "idx_contact_requester_addressee")) throw new ConflictException("Already requested")
 *   throw error
 * }
 */
export function isUniqueViolation(error, indexName) {
    var _a;
    if (!error || typeof error !== "object")
        return false;
    const { code, errno, message } = error;
    if (code !== "ER_DUP_ENTRY" && errno !== 1062)
        return false;
    if (indexName === undefined)
        return true;
    // "Duplicate entry '1-2' for key 'idx_name'" (MariaDB, MySQL 5.7) or "... for key 'table.idx_name'" (MySQL 8)
    const key = typeof message === "string" ? (_a = message.match(/for key '([^']+)'\s*$/)) === null || _a === void 0 ? void 0 : _a[1] : undefined;
    if (!key)
        return false;
    return key === indexName || key.endsWith(`.${indexName}`);
}
//# sourceMappingURL=uniqueViolation.js.map