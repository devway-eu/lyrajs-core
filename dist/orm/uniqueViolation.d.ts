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
export declare function isUniqueViolation(error: unknown, indexName?: string): boolean;
