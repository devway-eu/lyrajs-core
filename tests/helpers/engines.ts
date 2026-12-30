import { before } from "node:test"

import mysql from "mysql2/promise"

/**
 * MySQL 8's caching_sha2_password needs the server's RSA public key until the server has cached the password (a
 * full authentication since its start); mysql2 >= 3.26 refuses to fetch the key over a plain connection. A freshly
 * started test container has nothing cached, so the engine suites' plain connections would all fail: one TLS
 * connection per server fills the cache first (DatabaseAuth.engines.test.ts tests the refusal itself, with a fresh
 * user). Nothing happens on servers that accept the plain connection (MariaDB, MySQL 5.7, a warm MySQL 8).
 */
export async function primeAuthCache(url: string): Promise<void> {
  try {
    const connection = await mysql.createConnection(url)
    await connection.end()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED") throw error
    // Test containers use self-signed certificates
    const connection = await mysql.createConnection({ uri: url, ssl: { rejectUnauthorized: false } })
    await connection.end()
  }
}

/** Registers a before hook priming every server of the list */
export function primeAuthCacheBefore(urls: string[]): void {
  if (urls.length > 0) {
    before(async () => {
      for (const url of urls) await primeAuthCache(url)
    })
  }
}
